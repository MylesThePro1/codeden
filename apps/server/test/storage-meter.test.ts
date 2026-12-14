import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@codeden/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { GiB, measure, StorageMeter } from "../src/services/sessions/storage-meter";

const policy = { ...Settings.parse({}).worktrees, reserveGiB: 0, budgetGiB: 1 };
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-meter-"));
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

test("a warm start reuses the saved snapshot and only walks what changed", async () => {
  const a = join(home, "wt", "project", "a");
  const b = join(home, "wt", "project", "b");
  writeFileSync(join(a, "one.txt"), "x".repeat(1000));
  writeFileSync(join(b, "one.txt"), "x".repeat(2000));
  const walks: string[] = [];
  const counting = async (path: string) => {
    walks.push(path);
    return measure(path);
  };
  await new StorageMeter(home, counting).refresh();
  expect(walks).toContain(a);

  walks.length = 0;
  const warm = new StorageMeter(home, counting);
  await warm.refresh();
  // Unchanged folders cost one stat, not a walk.
  expect(walks).not.toContain(a);
  expect(walks).not.toContain(b);

  // A new file changes the folder's mtime: it is walked again.
  await new Promise((resolve) => setTimeout(resolve, 20));
  writeFileSync(join(a, "two.txt"), "y".repeat(500));
  walks.length = 0;
  await new StorageMeter(home, counting).refresh();
  expect(walks).toContain(a);
  expect(walks).not.toContain(b);
});

test("the total follows added and removed workspaces", async () => {
  const project = join(home, "wt", "project");
  const a = join(project, "a");
  const b = join(project, "b");
  writeFileSync(join(a, "one.txt"), "x".repeat(1000));
  writeFileSync(join(b, "one.txt"), "x".repeat(2000));
  const meter = new StorageMeter(home);
  const before = await meter.refresh();

  rmSync(a, { recursive: true });
  const c = join(project, "c");
  mkdirSync(c);
  writeFileSync(join(c, "one.txt"), "z".repeat(3000));
  const after = await meter.refresh();
  const expected =
    (await measure(b)).bytes +
    (await measure(c)).bytes +
    (await measure(join(home, "box-backups"))).bytes;
  expect(after).toBe(expected);
  expect(after).not.toBe(before);
});
