import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Session, Settings } from "@codeden/contracts";
import { afterEach, expect, test } from "vitest";
import { resolveWorktrees } from "../src/paths";
import type { RunnerPort } from "../src/services/runner-port";
import { StorageService } from "../src/services/sessions/storage";
import { StorageMeter } from "../src/services/sessions/storage-meter";
import type { WorktreeCleanup } from "../src/services/sessions/worktree-cleanup";
import { sampleSession } from "./helpers";

/**
 * Workspaces on a configured root (#172): a second temp folder stands in for
 * another drive. The default stays `<home>/wt`; the report, trash and moving
 * cover both roots.
 */

const dirs: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0).reverse()) rmSync(dir, { recursive: true, force: true });
});

function env() {
  const home = temp("coden-home-");
  const alt = temp("coden-alt-");
  const sessions = new Map<string, Session>();
  const calls: Array<{ name: string; from?: string; to?: string }> = [];
  let directory: string | null = null;
  let failOn: string | null = null;
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: async (command: { name: string; from?: string; to?: string }) => {
      calls.push(command);
      if (command.name === "workspace.busy") return { busy: false };
      if (command.name === "workspace.move") {
        if (failOn !== null && command.from === failOn) throw new Error("move failed");
        return { cwd: command.to };
      }
      return {};
    },
  } as unknown as RunnerPort;
  const repo = {
    workspaceSessions: () => [...sessions.values()].filter((s) => s.worktreePath || s.workspace),
    inFolder: (folder: string) =>
      [...sessions.values()].filter((s) => s.worktreePath === folder || s.cwd === folder),
    moving: () => false,
    exclusive: async <T>(_ids: string[], action: () => Promise<T>) => action(),
    workspaceUpdate: (ids: string[], change: (s: Session) => Session) => {
      for (const id of ids) sessions.set(id, change(sessions.get(id) as Session));
    },
    get: (id: string) => sessions.get(id) as Session,
  };
  const cleanup = {
    protectedBy: () => undefined,
    deps: {
      repo,
      projects: { list: () => [], get: (id: string) => ({ id, path: join(home, "repo") }) },
      runner,
      settings: () => Settings.parse({ worktrees: { directory } }),
    },
  } as unknown as WorktreeCleanup;
  const meter = new StorageMeter(home, undefined, () => resolveWorktrees(home, directory).roots);
  const storage = new StorageService(cleanup, meter);
  const add = (id: string, path: string) => {
    const session = {
      ...sampleSession,
      id,
      projectId: "p1",
      worktreePath: path,
      cwd: path,
    } as Session;
    sessions.set(id, session);
    return session;
  };
  return {
    home,
    alt,
    sessions,
    calls,
    storage,
    add,
    configure: (dir: string | null) => {
      directory = dir;
    },
    failOn: (from: string | null) => {
      failOn = from;
    },
  };
}

test("no setting keeps new workspaces in <home>/wt; a setting moves them, roots keep both", () => {
  const home = temp("coden-home-");
  expect(resolveWorktrees(home, null)).toEqual({
    dir: join(home, "wt"),
    source: "default",
    roots: [join(home, "wt")],
  });
  const alt = temp("coden-alt-");
  expect(resolveWorktrees(home, alt)).toEqual({
    dir: alt,
    source: "setting",
    roots: [join(home, "wt"), alt],
  });
});

test("the report lists workspaces and trash from both roots", async () => {
  const e = env();
  mkdirSync(join(e.home, "wt", "demo", "s1"), { recursive: true });
  mkdirSync(join(e.alt, "demo", "s2"), { recursive: true });
  mkdirSync(join(e.alt, "demo", "orphan"), { recursive: true });
  mkdirSync(join(e.home, "wt", ".trash"), { recursive: true });
  mkdirSync(join(e.alt, ".trash"), { recursive: true });
  writeFileSync(join(e.home, "wt", ".trash", "old-a"), "a".repeat(10));
  writeFileSync(join(e.alt, ".trash", "old-b"), "b".repeat(20));
  e.add("s1", join(e.home, "wt", "demo", "s1"));
  e.add("s2", join(e.alt, "demo", "s2"));
  e.configure(e.alt);
  // The meter answers 0 until it has measured a path once; warm both trash folders.
  await Promise.all([
    e.storage.meter.measurePath(join(e.home, "wt", ".trash")),
    e.storage.meter.measurePath(join(e.alt, ".trash")),
  ]);
  const report = await e.storage.report();
  expect(report.worktreesDir).toBe(e.alt);
  expect(report.worktreeRoots).toEqual([join(e.home, "wt"), e.alt]);
  // A workspace under either root is CodeDen storage, not an external checkout.
  expect(report.rows.map((r) => r.state)).not.toContain("blocked");
  expect(report.unknown).toEqual(expect.arrayContaining([join(e.alt, "demo", "orphan")]));
  // Both trash folders count: 10 bytes in one, 20 in the other.
  expect(report.trashBytes).toBeGreaterThanOrEqual(30);
});

test("moving workspaces sends one runner move per folder and updates stored paths", async () => {
  const e = env();
  const from = join(e.home, "wt", "demo", "s1");
  mkdirSync(from, { recursive: true });
  e.add("s1", from);
  e.configure(e.alt);
  const result = await e.storage.moveWorkspaces();
  expect(result.ok).toBe(true);
  expect(e.calls).toContainEqual(
    expect.objectContaining({
      name: "workspace.move",
      from: join(e.home, "wt", "demo", "s1"),
      to: join(e.alt, "demo", "s1"),
    }),
  );
  const moved = e.sessions.get("s1") as Session;
  expect(moved.worktreePath).toBe(join(e.alt, "demo", "s1"));
  expect(moved.cwd).toBe(join(e.alt, "demo", "s1"));
});

test("a failed move puts the moved folders back and leaves stored paths unchanged", async () => {
  const e = env();
  const first = join(e.home, "wt", "demo", "s1");
  const second = join(e.home, "wt", "demo", "s2");
  mkdirSync(first, { recursive: true });
  mkdirSync(second, { recursive: true });
  e.add("s1", first);
  e.add("s2", second);
  e.configure(e.alt);
  e.failOn(second);
  const result = await e.storage.moveWorkspaces();
  expect(result.ok).toBe(false);
  // The first move was undone in reverse.
  expect(e.calls).toContainEqual(
    expect.objectContaining({
      name: "workspace.move",
      from: join(e.alt, "demo", "s1"),
      to: join(e.home, "wt", "demo", "s1"),
    }),
  );
  expect((e.sessions.get("s1") as Session).worktreePath).toBe(first);
  expect((e.sessions.get("s2") as Session).worktreePath).toBe(second);
});
