import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { projects as projectRows, sessions as sessionRows } from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { runTool } from "../src/services/exec";
import { deleteProjectFolder } from "../src/services/projects/delete-folder";
import { ProjectService } from "../src/services/projects/project-service";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

/**
 * Permanent project-folder deletion (#182). Only a registered local project root may be
 * deleted, with the same busy rails as archive; links are never followed and protected
 * locations are refused before anything is removed.
 */

let dir: string;
let database: Database;
let store: EventStore;
let service: ProjectService;
let sessions: SessionRepo;
let made = 0;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
const dataHome = () => join(dir, "codeden-home");
const listed = () => service.list().map((p) => p.id);
const audits = () =>
  store
    .listAfter(0)
    .filter((e) => e.type === "project.folder_deleted")
    .map((e) => {
      const payload = e.payload as { outcome: string; remaining: number };
      return { outcome: payload.outcome, remaining: payload.remaining };
    });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-project-delete-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  service = new ProjectService({
    db: database.db,
    store,
    exec: runTool,
    projectsDir: join(dir, "clones"),
  });
  sessions = new SessionRepo(database.db, store);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

async function project(name: string): Promise<string> {
  mkdirSync(join(dir, name));
  const created = await service.create({ source: { type: "local", path: join(dir, name) } });
  return created.project.id;
}

function session(projectId: string, over: Partial<Session> = {}): Session {
  made += 1;
  const s: Session = {
    ...sampleSession,
    id: `s${made}`,
    projectId,
    workKey: `request:${made}`,
    scope: { projectId },
    ...over,
  };
  sessions.create(s, {} as Parameters<SessionRepo["create"]>[1]);
  return s;
}

describe("ProjectService.deleteFolder", () => {
  it("deletes a registered local folder, archives the project and keeps its sessions", async () => {
    const id = await project("scratch");
    const folder = join(dir, "scratch");
    mkdirSync(join(folder, "nested"));
    writeFileSync(join(folder, "nested", "file.txt"), "hello");
    const kept = session(id, { status: "stopped" });

    service.deleteFolder(id, "scratch", dataHome());

    expect(existsSync(folder)).toBe(false);
    expect(listed()).toEqual([]);
    // The projection: archived project metadata, the session row untouched.
    const row = database.db.select().from(projectRows).where(eq(projectRows.id, id)).get();
    expect(row?.archivedAt).not.toBeNull();
    expect(
      database.db.select().from(sessionRows).where(eq(sessionRows.id, kept.id)).get(),
    ).toBeDefined();
    expect(service.get(id).archivedAt).not.toBeNull();
    expect(audits()).toEqual([{ outcome: "complete", remaining: 0 }]);
  });

  it("refuses a GitHub project: its folder is a remote's checkout", async () => {
    const id = await project("remote");
    const folder = join(dir, "remote");
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/octo/app.git");
    await service.refresh(id);
    expect(service.get(id).kind).toBe("github");

    expect(() => service.deleteFolder(id, "remote", dataHome())).toThrow(
      expect.objectContaining({ status: 409, code: "project_not_local" }),
    );
    expect(existsSync(folder)).toBe(true);
    expect(listed()).toEqual([id]);
  });

  it("refuses while a session of the project is active", async () => {
    const id = await project("busy");
    writeFileSync(join(dir, "busy", "keep.txt"), "keep");
    session(id, { status: "running" });

    expect(() => service.deleteFolder(id, "busy", dataHome())).toThrow(
      expect.objectContaining({ status: 409, code: "project_has_active_sessions" }),
    );
    expect(readFileSync(join(dir, "busy", "keep.txt"), "utf8")).toBe("keep");
    expect(listed()).toEqual([id]);
  });

  it("refuses a confirmation that is not the exact project name", async () => {
    const id = await project("exact");
    expect(() => service.deleteFolder(id, "Exact", dataHome())).toThrow(
      expect.objectContaining({ status: 400, code: "delete_confirmation_mismatch" }),
    );
    expect(existsSync(join(dir, "exact"))).toBe(true);
  });

  it("refuses a missing folder without archiving the project", async () => {
    const id = await project("missing");
    // The project row outlives its folder (moved by hand, a removed drive).
    await removeTree(join(dir, "missing"));
    expect(() => service.deleteFolder(id, "missing", dataHome())).toThrow(
      expect.objectContaining({ status: 409, code: "project_folder_missing" }),
    );
    expect(listed()).toEqual([id]);
  });

  it("refuses a path that overlaps another registered project", async () => {
    const outer = await project("outer");
    mkdirSync(join(dir, "outer", "inner"));
    const inner = await service.create({
      source: { type: "local", path: join(dir, "outer", "inner") },
    });

    expect(() => service.deleteFolder(outer, "outer", dataHome())).toThrow(
      expect.objectContaining({ status: 409, code: "project_folder_unsafe" }),
    );
    expect(existsSync(join(dir, "outer", "inner"))).toBe(true);
    expect(listed()).toEqual([outer, inner.project.id]);
  });

  it("refuses a folder that contains CodeDen's own data home", async () => {
    const id = await project("protect");
    const protectedHome = join(dir, "protect", ".codeden-home");
    mkdirSync(protectedHome);

    expect(() => service.deleteFolder(id, "protect", protectedHome)).toThrow(
      expect.objectContaining({ status: 409, code: "project_folder_unsafe" }),
    );
    expect(existsSync(protectedHome)).toBe(true);
    expect(listed()).toEqual([id]);
  });

  it("refuses a registered path that is a link, and leaves its target alone", async () => {
    const target = join(dir, "target");
    mkdirSync(target);
    writeFileSync(join(target, "safe.txt"), "safe");
    const link = join(dir, "linked");
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    const created = await service.create({ source: { type: "local", path: link } });

    expect(() => service.deleteFolder(created.project.id, "linked", dataHome())).toThrow(
      expect.objectContaining({ status: 409, code: "project_folder_unsafe" }),
    );
    expect(readFileSync(join(target, "safe.txt"), "utf8")).toBe("safe");
  });

  it("unlinks a link inside the folder without touching its target", async () => {
    const id = await project("with-link");
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "safe.txt"), "safe");
    symlinkSync(
      outside,
      join(dir, "with-link", "shortcut"),
      process.platform === "win32" ? "junction" : "dir",
    );

    service.deleteFolder(id, "with-link", dataHome());

    expect(readFileSync(join(outside, "safe.txt"), "utf8")).toBe("safe");
    expect(existsSync(join(dir, "with-link"))).toBe(false);
  });

  it("refuses a protected location before deleting anything", () => {
    const fakeHome = join(dir, "home");
    mkdirSync(join(fakeHome, "work"), { recursive: true });
    writeFileSync(join(fakeHome, "work", "file.txt"), "keep");

    expect(() =>
      deleteProjectFolder(fakeHome, {
        dataHome: dataHome(),
        projectsDir: join(dir, "clones"),
        otherProjectPaths: [],
        roots: { keep: [fakeHome], system: [] },
      }),
    ).toThrow(expect.objectContaining({ status: 409, code: "project_folder_unsafe" }));
    expect(readFileSync(join(fakeHome, "work", "file.txt"), "utf8")).toBe("keep");
  });

  // A directory the process may not write to stops its entries from being unlinked;
  // Windows has no mode that reliably does this, and root ignores modes.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports a partial deletion honestly and keeps the project registered",
    async () => {
      const id = await project("partial");
      const locked = join(dir, "partial", "locked");
      mkdirSync(locked);
      writeFileSync(join(locked, "file.txt"), "still here");
      writeFileSync(join(dir, "partial", "gone.txt"), "removed");
      chmodSync(locked, 0o500);
      try {
        expect(() => service.deleteFolder(id, "partial", dataHome())).toThrow(
          expect.objectContaining({ status: 409, code: "project_folder_delete_failed" }),
        );
      } finally {
        chmodSync(locked, 0o700);
      }
      expect(readFileSync(join(locked, "file.txt"), "utf8")).toBe("still here");
      expect(existsSync(join(dir, "partial", "gone.txt"))).toBe(false);
      expect(listed()).toEqual([id]);
      expect(service.get(id).archivedAt).toBeNull();
      expect(audits()).toEqual([{ outcome: "partial", remaining: 1 }]);
    },
  );
});
