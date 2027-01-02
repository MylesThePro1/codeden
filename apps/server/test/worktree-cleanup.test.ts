import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ArchiveSessionResponse, defaultSettings, type Session } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionWorkdir } from "../src/services/sessions/workdir";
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
/** Restored through Git's checkout, which may write CRLF for LF text on Windows. */
const restoredText = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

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
    // A plain release saves uncommitted work automatically (#637); no separate save step.
    const result = await storage.act({ sessionId: id, action: "release" });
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

  it("saves uncommitted changes to a recovery point and releases the worktree automatically (#637)", async () => {
    const archived = await h.startFakeSession();
    const idle = await h.startFakeSession();
    const archivedTree = (await h.detail(archived)).session.worktreePath as string;
    const idleTree = (await h.detail(idle)).session.worktreePath as string;
    writeFileSync(join(archivedTree, "notes.txt"), "not committed\n");
    writeFileSync(join(idleTree, "notes.txt"), "not committed\n");

    // No inbox choice: archiving saves the uncommitted file and removes the worktree.
    const released = await archive(archived);
    expect(released.worktree).toEqual({ status: "removed", message: null });
    expect(released.session.archivedAt).toBeTruthy();
    expect(released.session.worktreeRemovedAt).toBeTruthy();
    expect(existsSync(archivedTree)).toBe(false);
    expect(branches()).toContain(released.session.branch as string);
    expect(released.session.workspace?.recovery?.tree).toBeTruthy();
    expect(released.session.workspace?.cleanup).toBeUndefined();

    // The saved work is restorable, not merely referenced: the file comes back.
    const storage = services().worktreeCleanup.storage;
    expect((await storage.act({ sessionId: archived, action: "restore" })).ok).toBe(true);
    expect(restoredText(join(archivedTree, "notes.txt"))).toBe("not committed\n");
    await archive(archived);

    // The sweep does the same for a dirty idle worktree: saves it first, then releases it.
    clock = Date.now() + 8 * DAY;
    expect(await services().worktreeCleanup.sweep()).toContain(idle);
    expect(existsSync(idleTree)).toBe(false);
    expect(services().sessionRepo.get(idle).workspace?.recovery?.tree).toBeTruthy();
    clock = Date.now();
  });

  it("releases a half-deleted leftover in CodeDen's folder and keeps its branch (#442)", async () => {
    const id = await h.startFakeSession();
    const before = (await h.detail(id)).session;
    const worktree = before.worktreePath as string;
    // The state an older version left: archived, the removal failed after deleting `.git`
    // and part of the files, and git has dropped the worktree.
    services().sessionRepo.update(id, (s) => ({ ...s, archivedAt: new Date().toISOString() }));
    mkdirSync(join(worktree, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(worktree, "node_modules", "pkg", "index.js"), "left over\n");
    rmSync(join(worktree, ".git"));
    execFileSync("git", ["-C", h.repo, "worktree", "prune"]);

    // No checkout is left to compare, and the branch tip pins every commit, so the leftover
    // folder goes and the branch stays.
    expect(await services().worktreeCleanup.sweep()).toContain(id);
    expect(existsSync(worktree)).toBe(false);
    expect((await h.detail(id)).session.worktreeRemovedAt).toBeTruthy();
    expect(branches()).toContain(before.branch as string);
  });

  it("releases ignored build output and copies, and saves any other ignored file to the recovery point (#637)", async () => {
    const id = await h.startFakeSession();
    const path = (await h.detail(id)).session.worktreePath as string;
    writeFileSync(join(h.repo, ".env.local"), "TOKEN=from-main\n");
    writeFileSync(join(path, ".env.local"), "TOKEN=from-main\n");
    writeFileSync(join(path, "next-env.d.ts"), '/// <reference types="next" />\n');
    writeFileSync(join(path, "tsconfig.tsbuildinfo"), "{}");
    writeFileSync(join(path, ".env.production"), "TOKEN=only-here\n");

    // Tool state nobody declared disposable is saved, not refused for a person to sort out.
    const released = await archive(id);
    expect(released.worktree.status).toBe("removed");
    expect(released.worktree.message).toContain(
      "Ignored files saved to the recovery point: .env.production",
    );
    expect(released.session.worktreeRemovedAt).toBeTruthy();
    expect(existsSync(path)).toBe(false);
    expect(released.session.workspace?.recovery?.tree).toBeTruthy();

    // Restoring brings the saved ignored file back.
    const storage = services().worktreeCleanup.storage;
    expect((await storage.act({ sessionId: id, action: "restore" })).ok).toBe(true);
    expect(restoredText(join(path, ".env.production"))).toBe("TOKEN=only-here\n");
    await archive(id);
    rmSync(join(h.repo, ".env.local"));
  });

  it("releases a checkout whose folder is already gone, and restores it from its branch (#752)", async () => {
    const id = await h.startFakeSession();
    const path = (await h.detail(id)).session.worktreePath as string;
    expect((await h.api("POST", `/sessions/${id}/stop`)).status).toBe(200);
    await waitUntil(async () =>
      (await h.detail(id)).session.status === "stopped" ? true : undefined,
    );
    // Deleted outside CodeDen: Git still lists the worktree, as prunable.
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });

    const archived = await archive(id);
    expect(archived.worktree).toEqual({ status: "removed", message: null });
    expect(archived.session.worktreeRemovedAt).toBeTruthy();
    const list = execFileSync("git", ["-C", h.repo, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
    });
    expect(list).not.toContain(basename(path));
    const recovery = services().sessionRepo.get(id).workspace?.recovery;
    expect(recovery?.head).toHaveLength(40);

    const sent = await h.api("POST", `/sessions/${id}/messages`, { input: { text: "again" } });
    expect(sent.status).toBe(200);
    await waitUntil(async () => {
      const s = (await h.detail(id)).session;
      return s.status === "idle" && !s.worktreeRemovedAt ? true : undefined;
    });
    expect(
      execFileSync("git", ["-C", path, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    ).toBe(recovery?.head);
    await archive(id);
  });

  it("ends a failed session's agent and revokes its MCP tokens when it is archived (#760)", async () => {
    const hosted = async () => {
      const status = await h.server.runner?.request({ name: "runner.status" });
      return new Set(status?.sessions.map((s) => s.sessionId));
    };
    const liveTokens = () => services().mcpTokens.liveSessionIds();
    const failedSession = async () => {
      const id = await h.startFakeSession();
      const sent = await h.api("POST", `/sessions/${id}/messages`, { input: { text: "[fail]" } });
      expect(sent.status).toBe(200);
      await waitUntil(async () =>
        (await h.detail(id)).session.status === "failed" ? true : undefined,
      );
      // A failed turn keeps the agent running with its token, for the next message.
      expect((await hosted()).has(id)).toBe(true);
      expect(liveTokens().has(id)).toBe(true);
      return id;
    };

    const archived = await archive(await failedSession());
    expect(archived.session.status).toBe("failed");
    expect((await hosted()).has(archived.session.id)).toBe(false);
    expect(liveTokens().has(archived.session.id)).toBe(false);

    // Archived without being stopped, as earlier versions did: the sweep stops it.
    const left = await failedSession();
    services().sessionRepo.update(left, (s) => ({ ...s, archivedAt: new Date().toISOString() }));
    await services().worktreeCleanup.sweep();
    expect((await hosted()).has(left)).toBe(false);
    expect(liveTokens().has(left)).toBe(false);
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

  it("records one release for stopped dependants and restores the exact branch for both", async () => {
    const owner = await h.startFakeSession();
    const borrower = await h.startFakeSession();
    const s = services().sessionRepo.get(owner);
    const path = s.worktreePath as string;
    await archive(borrower);
    services().sessionRepo.update(borrower, (b) => ({
      ...b,
      archivedAt: null,
      worktreePath: null,
      worktreeRemovedAt: null,
      cwd: path,
      status: "stopped",
      branch: s.branch,
    }));
    const storage = services().worktreeCleanup.storage;
    await storage.act({ sessionId: owner, action: "pin" });
    expect((await storage.act({ sessionId: owner, action: "release" })).ok).toBe(false);
    await storage.act({ sessionId: owner, action: "unpin" });
    const result = await storage.act({ sessionId: owner, action: "release" });
    expect(result.ok, result.message).toBe(true);
    expect(services().sessionRepo.get(borrower).workspace?.owner).toBe(owner);
    expect(services().sessionRepo.get(borrower).worktreeRemovedAt).toBeTruthy();
    const recovery = services().sessionRepo.get(owner).workspace?.recovery;
    expect(recovery?.head).toHaveLength(40);
    const send = await h.api("POST", `/sessions/${borrower}/messages`, {
      input: { text: "continue" },
    });
    expect(send.status, JSON.stringify(send.body)).toBe(200);
    expect(services().sessionRepo.get(owner).worktreeRemovedAt).toBeNull();
    expect(
      execFileSync("git", ["-C", path, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    ).toBe(recovery?.head);
    await archive(borrower);
    await archive(owner);
  });
  it("keeps an open PR's worktree, and releases other verified inactive ones", async () => {
    const idle = await h.startFakeSession();
    const reviewed = await h.startFakeSession();
    services().sessionRepo.update(reviewed, (s) => ({
      ...s,
      pr: { number: 7, url: "https://github.com/acme/app/pull/7", state: "open" },
    }));
    const idleTree = (await h.detail(idle)).session.worktreePath as string;
    const reviewedTree = (await h.detail(reviewed)).session.worktreePath as string;

    clock = Date.now();
    expect(await services().worktreeCleanup.sweep()).toEqual([]);

    clock = Date.now() + 8 * DAY;
    const removed = await services().worktreeCleanup.sweep();
    expect(removed).toContain(idle);
    expect(removed).not.toContain(reviewed);
    expect(existsSync(idleTree)).toBe(false);
    expect(existsSync(reviewedTree)).toBe(true);
    expect((await h.detail(idle)).session.worktreeRemovedAt).toBeTruthy();

    // Archiving the session is the explicit override of the open-PR protection.
    await archive(reviewed);
    expect((await h.detail(reviewed)).session.worktreeRemovedAt).toBeTruthy();
  });

  it("leaves inactive worktrees alone when cleanup is off", async () => {
    const id = await h.startFakeSession();
    const res = await h.api("PATCH", "/settings", { worktrees: { cleanup: false } });
    expect(res.status).toBe(200);
    clock = Date.now() + 30 * DAY;
    expect(await services().worktreeCleanup.sweep()).not.toContain(id);
    expect(existsSync((await h.detail(id)).session.worktreePath as string)).toBe(true);
    await h.api("PATCH", "/settings", { worktrees: { cleanup: true } });
  });

  it("cleans up a project's worktrees when the project is archived", async () => {
    const id = await h.startFakeSession();
    const worktree = (await h.detail(id)).session.worktreePath as string;
    clock = Date.now();
    expect((await h.api("DELETE", `/projects/${h.projectId}`)).status).toBe(200);
    await waitUntil(async () =>
      (await h.detail(id)).session.worktreeRemovedAt ? true : undefined,
    );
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
    // An open or draft PR keeps the worktree until the session is archived.
    expect(cleanupDue({ ...base, pr: { ...pr, state: "draft" } }, now, settings)).toBe(false);
    expect(cleanupDue({ ...base, pr: { ...pr, state: "open" } }, now, settings)).toBe(false);
    expect(
      cleanupDue({ ...base, archivedAt: old, pr: { ...pr, state: "open" } }, now, settings),
    ).toBe(true);
    expect(cleanupDue({ ...base, pr: { ...pr, state: "merged" } }, now, settings)).toBe(true);
    expect(cleanupDue({ ...base, pr: { ...pr, state: "closed" } }, now, settings)).toBe(true);
    expect(cleanupDue({ ...base, worktreeRemovedAt: old }, now, settings)).toBe(false);
    expect(cleanupDue({ ...base, worktreePath: null }, now, settings)).toBe(false);
    expect(cleanupDue({ ...base, role: "pm" }, now, settings)).toBe(false);
  });

  it("retries archived sessions even with cleanup off", () => {
    const off = { ...settings, cleanup: false };
    expect(cleanupDue(base, now, off)).toBe(false);
    const archived = { ...base, archivedAt: old, updatedAt: now.toISOString() };
    expect(cleanupDue(archived, now, off)).toBe(true);
  });

  it("refuses the workdir of a removed worktree", () => {
    expect(sessionWorkdir(base)).toBe(base.worktreePath);
    expect(() => sessionWorkdir({ ...base, worktreeRemovedAt: old })).toThrow(/cleaned up/);
  });
});
