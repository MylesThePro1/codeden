import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArchiveSessionResponse, defaultSettings, type Session } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupDue } from "../src/services/sessions/worktree-cleanup";
import { sampleSession } from "./helpers";
import { type Harness, startHarness, waitUntil } from "./support/harness";

const DAY = 24 * 60 * 60 * 1000;
let clock = Date.now();
let h: Harness;

beforeAll(async () => {
  h = await startHarness(
    { worktreeCleanup: { now: () => new Date(clock), initialDelayMs: 60 * 60_000 } },
    { ".gitignore": "next-env.d.ts\n*.tsbuildinfo\n.env*\n" },
  );
});

afterAll(async () => {
  await h?.close();
});

const archive = async (id: string, body: unknown = {}) => {
  const res = await h.api("POST", `/sessions/${id}/archive`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return ArchiveSessionResponse.parse(res.body);
};
const branches = () =>
  execFileSync("git", ["-C", h.repo, "branch", "--list", "codeden/*"], { encoding: "utf8" });
const services = () => h.server.services;

describe("worktree cleanup (§9)", () => {
  it("round-trips staged, unstaged and untracked changes after the branch disappears", async () => {
    const id = await h.startFakeSession();
    const s = (await h.detail(id)).session;
    const path = s.worktreePath as string;
    const file = join(path, "saved.txt");
    writeFileSync(file, "stage");
    execFileSync("git", ["-C", path, "add", "saved.txt"]);
    writeFileSync(file, "edit");
    writeFileSync(join(path, "extra.txt"), "extra");
    const storage = services().worktreeCleanup.storage;
    expect((await storage.act({ sessionId: id, action: "release" })).ok).toBe(false);
    const result = await storage.act({ sessionId: id, action: "save" });
    expect(result.ok, result.message).toBe(true);
    expect(existsSync(path)).toBe(false);
    execFileSync("git", ["-C", h.repo, "branch", "-D", s.branch as string]);
    expect((await storage.act({ sessionId: id, action: "restore" })).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("edit");
    expect(readFileSync(join(path, "extra.txt"), "utf8")).toBe("extra");
    expect(execFileSync("git", ["-C", path, "show", ":saved.txt"], { encoding: "utf8" })).toBe(
      "stage",
    );
    await archive(id, { force: true });
  });
  it("archives a session: removes the worktree, keeps the branch, restores it on the next message", async () => {
    const id = await h.startFakeSession();
    const before = (await h.detail(id)).session;
    const worktree = before.worktreePath as string;
    expect(existsSync(worktree)).toBe(true);

    const archived = await archive(id);
    expect(archived.worktree).toEqual({ status: "removed", message: null });
    expect(archived.session.archivedAt).toBeTruthy();
    expect(archived.session.worktreeRemovedAt).toBeTruthy();
    expect(existsSync(worktree)).toBe(false);
    expect(branches()).toContain(before.branch as string);

    // Files and terminals explain what happened instead of failing on a missing folder.
    const files = await h.api("GET", `/sessions/${id}/files`);
    expect(files.status).toBe(409);
    expect(JSON.stringify(files.body)).toContain("worktree_removed");

    const sent = await h.api("POST", `/sessions/${id}/messages`, { input: { text: "again" } });
    expect(sent.status).toBe(200);
    const after = await waitUntil(async () => {
      const s = (await h.detail(id)).session;
      return s.status === "idle" && !s.worktreeRemovedAt ? s : undefined;
    });
    expect(after.archivedAt).toBeNull();
    expect(after.worktreePath).toBe(worktree);
    expect(existsSync(worktree)).toBe(true);
  });

  it("keeps a worktree with uncommitted changes unless forced, and says when it discarded them", async () => {
    const archived = await h.startFakeSession();
    const idle = await h.startFakeSession();
    const archivedTree = (await h.detail(archived)).session.worktreePath as string;
    const idleTree = (await h.detail(idle)).session.worktreePath as string;
    writeFileSync(join(archivedTree, "notes.txt"), "not committed\n");
    writeFileSync(join(idleTree, "notes.txt"), "not committed\n");

    const kept = await archive(archived);
    expect(kept.worktree.status).toBe("kept_changes");
    expect(kept.session.archivedAt).toBeTruthy();
    expect(kept.session.worktreeRemovedAt).toBeFalsy();
    expect(existsSync(join(archivedTree, "notes.txt"))).toBe(true);
    // The sweep retries archived sessions, but never discards changes the user didn't.
    expect(await services().worktreeCleanup.sweep()).not.toContain(archived);
    expect(existsSync(join(archivedTree, "notes.txt"))).toBe(true);

    const forced = await archive(archived, { force: true });
    expect(forced.worktree).toEqual({
      status: "removed",
      message: "Its uncommitted changes were discarded",
    });
    expect(forced.session.worktreeRemovedAt).toBeTruthy();
    expect(existsSync(archivedTree)).toBe(false);
    expect(branches()).toContain(forced.session.branch as string);

    clock = Date.now() + 8 * DAY;
    expect(await services().worktreeCleanup.sweep()).not.toContain(idle);
    expect(existsSync(join(idleTree, "notes.txt"))).toBe(true);
    clock = Date.now();
  });

  it("never removes a worktree another live session works in", async () => {
    const owner = await h.startFakeSession();
    const other = await h.startFakeSession();
    const worktree = (await h.detail(owner)).session.worktreePath as string;
    const otherCwd = (await h.detail(other)).session.cwd;
    services().sessionRepo.update(other, (s) => ({ ...s, cwd: worktree }));

    const refused = await archive(owner);
    expect(refused.worktree.status).toBe("failed");
    expect(refused.worktree.message).toMatch(/Another session/);
    expect(existsSync(worktree)).toBe(true);

    // Archiving again retries once the folder is free.
    services().sessionRepo.update(other, (s) => ({ ...s, cwd: otherCwd }));
    expect((await archive(owner)).worktree.status).toBe("removed");
    expect(existsSync(worktree)).toBe(false);
  });
});

describe("cleanupDue", () => {
  const settings = defaultSettings().worktrees;
  const now = new Date("2026-11-20T00:00:00.000Z");
  const old = "2026-11-01T00:00:00.000Z";
  const base: Session = {
    ...sampleSession,
    role: "agent",
    projectId: "p1",
    status: "idle",
    worktreePath: "/home/me/.codeden/wt/app/s1",
    updatedAt: old,
  };

  it("removes inactive worktrees and keeps busy or recent ones", () => {
    expect(cleanupDue(base, now, settings)).toBe(true);
    expect(cleanupDue({ ...base, updatedAt: "2026-11-19T12:00:00.000Z" }, now, settings)).toBe(
      false,
    );
    for (const status of ["running", "waiting", "starting", "queued"] as const) {
      expect(cleanupDue({ ...base, status }, now, settings)).toBe(false);
    }
    const pr = { number: 1, url: "https://github.com/acme/app/pull/1" };
    expect(cleanupDue({ ...base, pr: { ...pr, state: "draft" } }, now, settings)).toBe(true);
    expect(cleanupDue({ ...base, pr: { ...pr, state: "merged" } }, now, settings)).toBe(true);
    expect(cleanupDue({ ...base, worktreeRemovedAt: old }, now, settings)).toBe(false);
    expect(cleanupDue({ ...base, worktreePath: null }, now, settings)).toBe(false);
    expect(cleanupDue({ ...base, role: "pm" }, now, settings)).toBe(false);
  });
});
