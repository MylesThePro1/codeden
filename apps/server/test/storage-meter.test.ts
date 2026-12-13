import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@codeden/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { GiB, StorageMeter } from "../src/services/sessions/storage-meter";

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
