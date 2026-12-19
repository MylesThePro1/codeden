import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Session, Settings, type StorageReport } from "@codeden/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RunnerPort } from "../src/services/runner-port";
import { StorageService } from "../src/services/sessions/storage";
import { StorageMeter } from "../src/services/sessions/storage-meter";
import type { WorktreeCleanup } from "../src/services/sessions/worktree-cleanup";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-storage-report-"));
  mkdirSync(join(home, "wt", "project"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** A promise a test opens when it wants the gated call to continue. */
function gate() {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open: () => open() };
}

function session(id: string): Session {
  const path = join(home, "wt", "project", id);
  mkdirSync(path, { recursive: true });
  return {
    id,
    projectId: "p1",
    title: id,
    purpose: id,
    status: "running",
    branch: `codeden/${id}`,
    cwd: path,
    worktreePath: path,
    updatedAt: new Date().toISOString(),
    workspace: { backend: "local", generated: true },
  } as unknown as Session;
}

interface Setup {
  sessions?: Session[];
  sizeOf?: (path: string) => Promise<{ bytes: number; singleLinkBytes: number }>;
  busy?: Promise<void>;
  inspect?: Promise<void>;
}

function setup(options: Setup = {}) {
  const walked: string[] = [];
  const meter = new StorageMeter(home, async (path) => {
    walked.push(path);
    return options.sizeOf?.(path) ?? { bytes: 0, singleLinkBytes: 0 };
  });
  const sessions = options.sessions ?? [];
  let busyCalls = 0;
  let inspectCalls = 0;
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: async (command: { name: string }) => {
      if (command.name === "workspace.busy") {
        busyCalls++;
        await options.busy;
        return { busy: false };
      }
      if (command.name === "workspace.inspect") {
        inspectCalls++;
        await options.inspect;
        return {
          blocker: null,
          changes: false,
          bytes: 0,
          head: null,
          branch: null,
          singleLinkBytes: 0,
        };
      }
      throw new Error(`unexpected command ${command.name}`);
    },
  } as unknown as RunnerPort;
  const cleanup = {
    protectedBy: () => undefined,
    deps: {
      repo: {
        workspaceSessions: () => sessions,
        get: (id: string) => sessions.find((s) => s.id === id),
        inFolder: () => [],
        moving: () => false,
        workspaceUpdate: () => undefined,
      },
      projects: { list: () => [], get: () => ({ path: home }) },
      settings: () => Settings.parse({}),
      runner,
    },
  } as unknown as WorktreeCleanup;
  const storage = new StorageService(cleanup, meter);
  return {
    storage,
    meter,
    walked,
    busyCalls: () => busyCalls,
    inspectCalls: () => inspectCalls,
    snapshot: () => (storage as unknown as { snapshot?: StorageReport }).snapshot,
  };
}

/** Wait until the background scan is no longer running. */
async function settled(storage: StorageService) {
  await vi.waitFor(async () => expect((await storage.report()).scanning).toBeFalsy());
}

test("a cached snapshot answers at once while the runner inspection is still pending", async () => {
  const s = session("s1");
  const busy = gate();
  const { storage, meter, busyCalls } = setup({
    sessions: [s],
    busy: busy.promise,
    sizeOf: async () => ({ bytes: 123, singleLinkBytes: 100 }),
  });
  await meter.measurePath(s.worktreePath as string);
  void storage.report();
  await vi.waitFor(() => expect(busyCalls()).toBe(1));
  // The inspection is blocked, yet the snapshot comes back with the cached size.
  const report = await storage.report();
  expect(report.rows[0]?.bytes).toBe(123);
  expect(report.scanning).toBe(true);
  busy.open();
});

test("the background scan fills rows in and publishes the result", async () => {
  const s = session("s1");
  const busy = gate();
  const inspect = gate();
  const { storage, busyCalls } = setup({
    sessions: [s],
    busy: busy.promise,
    inspect: inspect.promise,
  });
  await storage.report();
  await vi.waitFor(() => expect(busyCalls()).toBe(1));
  busy.open();
  inspect.open();
  await vi.waitFor(async () => expect((await storage.report()).rows[0]?.state).toBe("ready"));
  const report = await storage.report();
  expect(report.scanning).toBeFalsy();
  expect(report.measuredAt).toBeTruthy();
});

test("a second request joins the running scan instead of starting another", async () => {
  const busy = gate();
  const { storage, walked, busyCalls } = setup({
    sessions: [session("s1"), session("s2")],
    busy: busy.promise,
  });
  const first = storage.report();
  const second = storage.report();
  await Promise.all([first, second]);
  // "Measure now" while a scan runs joins it too.
  await storage.measureNow();
  await vi.waitFor(() => expect(busyCalls()).toBe(2));
  // Two rows plus trash, artifacts and backups, walked once in total.
  expect(walked).toHaveLength(5);
  busy.open();
});

test("cancelling stops the scan: no further rows start and its result is dropped", async () => {
  const busy = gate();
  const { storage, busyCalls, snapshot } = setup({
    sessions: [session("s1"), session("s2"), session("s3")],
    busy: busy.promise,
  });
  await storage.report();
  await vi.waitFor(() => expect(busyCalls()).toBe(2));
  expect(storage.cancelMeasure()).toEqual({ cancelled: true });
  expect(storage.cancelMeasure()).toEqual({ cancelled: false });
  busy.open();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // The two gated rows finished after the cancel, but the third never started.
  expect(busyCalls()).toBe(2);
  expect(snapshot()?.rows.every((row) => row.state !== "ready")).toBe(true);
});

test("an unchanged worktree is not walked again", async () => {
  const s = session("s1");
  const { storage, walked } = setup({
    sessions: [s],
    sizeOf: async () => ({ bytes: 10, singleLinkBytes: 10 }),
  });
  await storage.report();
  await settled(storage);
  const first = walked.length;
  expect(first).toBe(4);
  await storage.measureNow();
  await settled(storage);
  expect(walked).toHaveLength(first);
});

test("a workspace outside the managed roots is never scanned", async () => {
  const outside = join(home, "elsewhere", "s1");
  mkdirSync(outside, { recursive: true });
  const s = { ...session("s1"), worktreePath: outside, cwd: outside } as Session;
  const { storage, walked } = setup({ sessions: [s] });
  await storage.report();
  await settled(storage);
  expect((await storage.report()).rows[0]).toMatchObject({
    state: "blocked",
    reason: "Outside CodeDen storage",
  });
  expect(walked).not.toContain(outside);
});
