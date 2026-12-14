import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Settings } from "@codeden/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { GiB, StorageMeter } from "../src/services/sessions/storage-meter";

const policy = { ...Settings.parse({}).worktrees, reserveGiB: 0, budgetGiB: 1 };
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-meter-"));
  mkdirSync(join(home, "box-backups"));
  for (const name of ["a", "b"]) mkdirSync(join(home, "wt", "project", name), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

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

test("an unchanged workspace is not walked again", async () => {
  writeFileSync(join(home, "wt", "project", "a", "file.ts"), "x");
  let walks = 0;
  const meter = new StorageMeter(home, async () => {
    walks++;
    return { bytes: 1, singleLinkBytes: 0 };
  });
  await meter.refresh();
  const first = walks;
  await meter.refresh();
  expect(walks).toBe(first);
});

test("a changed workspace is walked again, the others are not", async () => {
  const meter = new StorageMeter(home, async () => ({ bytes: 1, singleLinkBytes: 0 }));
  await meter.refresh();
  const changed = join(home, "wt", "project", "a");
  writeFileSync(join(changed, "new.ts"), "x");
  utimesSync(changed, new Date(), new Date());
  const paths: string[] = [];
  const restarted = new StorageMeter(home, async (path) => {
    paths.push(basename(path));
    return { bytes: 2, singleLinkBytes: 0 };
  });
  expect(await restarted.refresh()).toBe(4);
  expect(paths).toContain("a");
  expect(paths).not.toContain("b");
});

test("the total follows added and removed workspaces", async () => {
  const meter = new StorageMeter(home, async (path) => ({
    bytes: { a: 10, b: 20, c: 30 }[basename(path)] ?? 0,
    singleLinkBytes: 0,
  }));
  expect(await meter.refresh()).toBe(30);
  mkdirSync(join(home, "wt", "project", "c"));
  expect(await meter.refresh()).toBe(60);
  rmSync(join(home, "wt", "project", "a"), { recursive: true, force: true });
  expect(await meter.refresh()).toBe(50);
});

test("invalidating one workspace walks only that one", async () => {
  const paths: string[] = [];
  const meter = new StorageMeter(home, async (path) => {
    paths.push(basename(path));
    return { bytes: 1, singleLinkBytes: 0 };
  });
  await meter.refresh();
  paths.length = 0;
  meter.invalidate(join(home, "wt", "project", "a"));
  await meter.refresh();
  expect(paths).toEqual(["a"]);
});

test("a restart reuses the saved snapshot", async () => {
  mkdirSync(join(home, "wt", "project", "a", "sub"), { recursive: true });
  writeFileSync(join(home, "wt", "project", "a", "sub", "file.ts"), "hello");
  const first = new StorageMeter(home);
  const total = await first.refresh();
  expect(total).toBeGreaterThan(0);
  let walks = 0;
  const second = new StorageMeter(home, async () => {
    walks++;
    return { bytes: 0, singleLinkBytes: 0 };
  });
  expect(await second.refresh()).toBe(total);
  expect(walks).toBe(0);
});
