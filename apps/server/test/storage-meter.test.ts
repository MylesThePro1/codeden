import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@codeden/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { children, GiB, StorageMeter } from "../src/services/sessions/storage-meter";

const policy = { ...Settings.parse({}).worktrees, reserveGiB: 0, budgetGiB: 1 };
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-meter-"));
  for (const name of ["a", "b"]) mkdirSync(join(home, "wt", "project", name), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test("a start never waits for a scan, and an allocation doesn't cause another", async () => {
  let scans = 0;
  let finish = () => {};
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const meter = new StorageMeter(home, async () => {
    scans++;
    await gate;
    return { bytes: 1, singleLinkBytes: 1 };
  });
  // The scan can't finish yet: answers here would hang if they waited for it.
  expect(await meter.blocked(policy)).toBeNull();
  expect(await meter.blocked(policy)).toBeNull();
  finish();
  await meter.refresh();
  const measured = scans;
  meter.invalidate(join(home, "wt", "project", "a"));
  expect(await meter.blocked(policy)).toBeNull();
  await new Promise((resolve) => setImmediate(resolve));
  expect(scans).toBe(measured);
});

test("the budget still refuses new workspaces once it is measured as used up", async () => {
  const meter = new StorageMeter(home, async () => ({ bytes: GiB, singleLinkBytes: GiB }));
  await meter.refresh();
  expect(await meter.blocked(policy)).toBe("Workspace storage budget reached");
});

test("returns last known size immediately and measures in background", async () => {
  let calls = 0;
  let finish = () => {};
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const dir = join(home, "wt", "project", "a");
  const meter = new StorageMeter(home, async () => {
    calls++;
    await gate;
    return { bytes: 42, singleLinkBytes: 7 };
  });
  expect(await meter.size(dir)).toEqual({ bytes: 0, singleLinkBytes: 0 });
  expect(meter.unknownSize(dir)).toBe(true);
  expect(meter.pendingSize(dir)).toBe(true);
  expect(await meter.size(dir)).toEqual({ bytes: 0, singleLinkBytes: 0 });
  expect(calls).toBe(1);
  finish();
  expect(await meter.measurePath(dir)).toEqual({ bytes: 42, singleLinkBytes: 7 });
  expect(meter.unknownSize(dir)).toBe(false);
  expect(meter.pendingSize(dir)).toBe(false);
  expect(await meter.size(dir)).toEqual({ bytes: 42, singleLinkBytes: 7 });
});

test("re-measures a changed directory and keeps sizes correct", async () => {
  const root = join(home, "wt", "project", "a");
  writeFileSync(join(root, "src.txt"), "hi");
  const meter = new StorageMeter(home);
  expect((await meter.measurePath(root)).bytes).toBe(2);

  writeFileSync(join(root, "src.txt"), "hello!");
  meter.invalidate(root);
  expect((await meter.measurePath(root)).bytes).toBe(6);
});

test("skips unchanged subdirectories by mtime during re-measure", async () => {
  const root = join(home, "wt", "project", "a");
  const sub = join(root, "node_modules", "pkg");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, "index.js"), "aaaaa");
  writeFileSync(join(root, "src.txt"), "hi");
  const meter = new StorageMeter(home);
  expect((await meter.measurePath(root)).bytes).toBe(7);

  // Root changes; unchanged subdir is reused from dir cache.
  writeFileSync(join(root, "other.txt"), "hey");
  expect((await meter.measurePath(root)).bytes).toBe(10);
  const dirs = (meter as unknown as { dirs: Map<string, { bytes: number }> }).dirs;
  expect(dirs.get(sub)?.bytes).toBe(5);

  // Changed subdir mtime forces that directory to be re-measured.
  writeFileSync(join(sub, "index.js"), "aa");
  const next = new Date(Date.now() + 5000);
  utimesSync(sub, next, next);
  expect((await meter.measurePath(root)).bytes).toBe(7);
});

test("a deep change under an unchanged root is measured after a restart", async () => {
  const root = join(home, "wt", "project", "a");
  const deep = join(root, "src", "mod");
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, "file.ts"), "x".repeat(100));
  const first = new StorageMeter(home);
  expect(await first.refresh()).toBe(100);

  writeFileSync(join(deep, "added.ts"), "y".repeat(15_000));
  utimesSync(deep, new Date(), new Date());
  const second = new StorageMeter(home);
  expect(await second.refresh()).toBe(15_100);
});

test("never follows a link out of the workspaces root", async () => {
  const outside = mkdtempSync(join(tmpdir(), "codeden-meter-outside-"));
  writeFileSync(join(outside, "big.bin"), "x".repeat(10_000));
  const root = join(home, "wt", "project", "a");
  const link = join(root, "outside");
  try {
    symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  } catch {
    rmSync(outside, { recursive: true, force: true });
    return; // this environment does not allow links
  }
  try {
    const meter = new StorageMeter(home);
    expect((await meter.measurePath(root)).bytes).toBe(0);
    expect(children(root)).not.toContain(link);
  } finally {
    unlinkSync(link);
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a restart reuses the saved root sizes and skips unchanged workspaces", async () => {
  const root = join(home, "wt", "project", "a");
  writeFileSync(join(root, "file.ts"), "hello");
  const first = new StorageMeter(home);
  expect(await first.refresh()).toBe(5);

  let walks = 0;
  const second = new StorageMeter(home, async () => {
    walks++;
    return { bytes: 0, singleLinkBytes: 0 };
  });
  // Answers from the snapshot at once, without walking.
  expect(await second.size(root)).toEqual({ bytes: 5, singleLinkBytes: 5 });
  expect(walks).toBe(0);
  expect(second.pendingSize(root)).toBe(false);
  const dirs = (second as unknown as { dirs: Map<string, unknown> }).dirs;
  expect(dirs.has(root)).toBe(true);
});
