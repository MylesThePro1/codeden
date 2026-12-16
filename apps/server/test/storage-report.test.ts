import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Session, Settings } from "@codeden/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StorageService } from "../src/services/sessions/storage";
import { StorageMeter } from "../src/services/sessions/storage-meter";
import type { WorktreeCleanup } from "../src/services/sessions/worktree-cleanup";

let home: string;
let meter: StorageMeter;
let sizeCalls: number;
let storage: StorageService;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-storage-report-"));
  meter = new StorageMeter(home);
  sizeCalls = 0;
  const size = meter.size.bind(meter);
  meter.size = (path: string) => {
    sizeCalls++;
    return size(path);
  };
  const session = { id: "s1" } as Session;
  const cleanup = {
    protectedBy: () => undefined,
    deps: {
      repo: {
        workspaceSessions: () => [],
        get: () => session,
        moving: () => false,
        workspaceUpdate: () => undefined,
      },
      projects: { list: () => [] },
      settings: () => Settings.parse({}),
    },
  } as unknown as WorktreeCleanup;
  storage = new StorageService(cleanup, meter);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

test("an immediate repeat report answers from the last scan instead of rescanning", async () => {
  const first = await storage.report();
  // One scan measures the three always-present paths (trash, artifacts, backups) once.
  expect(sizeCalls).toBe(3);
  const second = await storage.report();
  expect(second).toBe(first);
  expect(sizeCalls).toBe(3);
});

test("an external invalidation (allocation/removal) clears the cached report", async () => {
  await storage.report();
  expect(sizeCalls).toBe(3);
  await storage.report();
  expect(sizeCalls).toBe(3);
  storage.invalidateReport();
  await storage.report();
  expect(sizeCalls).toBe(6);
});

test("an action during an in-flight scan is not lost when the scan completes", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let gatedCalls = 0;
  const size = meter.size.bind(meter);
  meter.size = async (path: string) => {
    gatedCalls++;
    await gate;
    return size(path);
  };
  const inFlight = storage.report();
  // Wait until the scan is actually inside the gated meter calls (one per measured path).
  await vi.waitFor(() => expect(gatedCalls).toBe(3));
  expect(await storage.act({ sessionId: "s1", action: "pin" })).toEqual({
    ok: true,
    message: "Workspace pinned",
  });
  release();
  await inFlight;
  // The pre-action scan result must not have been cached: the next report rescans...
  await storage.report();
  expect(gatedCalls).toBe(6);
  // ...and that fresh result is cached normally.
  await storage.report();
  expect(gatedCalls).toBe(6);
});

test("a workspace action clears the cached report, so the next report scans again", async () => {
  await storage.report();
  expect(sizeCalls).toBe(3);
  expect(await storage.act({ sessionId: "s1", action: "pin" })).toEqual({
    ok: true,
    message: "Workspace pinned",
  });
  await storage.report();
  expect(sizeCalls).toBe(6);
});
