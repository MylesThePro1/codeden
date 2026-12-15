import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { StorageMeter } from "../src/services/sessions/storage-meter";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-meter-scan-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn: () => boolean, timeoutMs = 5000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("timeout");
    await wait(10);
  }
}

test("peek returns pending on first look and fills in after background measure", async () => {
  const dir = join(home, "wt", "p", "s1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "a.txt"), "hello");
  const meter = new StorageMeter(home);

  const first = meter.peek(dir);
  expect(first.pending).toBe(true);
  expect(first.size.bytes).toBe(0);

  await waitUntil(() => !meter.peek(dir).pending);
  const second = meter.peek(dir);
  expect(second.pending).toBe(false);
  expect(second.size.bytes).toBe(5);
});

test("unchanged directory is not walked again (mtime skip)", async () => {
  const dir = join(home, "wt", "p", "s1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "a.txt"), "hello");
  let calls = 0;
  const meter = new StorageMeter(home, async (path: string) => {
    calls++;
    const { lstat, readdir } = await import("node:fs/promises");
    const { join: j } = await import("node:path");
    let bytes = 0;
    const stack = [path];
    while (stack.length) {
      const d = stack.pop() as string;
      const st = await lstat(d).catch(() => null);
      if (!st || !st.isDirectory()) continue;
      for (const e of await readdir(d, { withFileTypes: true })) {
        const f = j(d, e.name);
        if (e.isDirectory()) stack.push(f);
        else if (e.isFile()) {
          const s = await lstat(f).catch(() => null);
          if (s?.isFile()) bytes += s.size;
        }
      }
    }
    const st = await lstat(path);
    return { size: { bytes, singleLinkBytes: 0 }, mtimeMs: st.mtimeMs };
  });

  const r1 = await meter.measureAndCache(dir);
  expect(r1.pending).toBe(false);
  expect(r1.size.bytes).toBe(5);
  expect(calls).toBe(1);

  const r2 = await meter.measureAndCache(dir);
  expect(r2.pending).toBe(false);
  expect(r2.size.bytes).toBe(5);
  expect(calls).toBe(1);
});

test("report-style peek does not block on full walk", async () => {
  const dirs: string[] = [];
  for (let i = 0; i < 20; i++) {
    const d = join(home, "wt", "p", `s${i}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "a.txt"), "hello");
    dirs.push(d);
  }
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const meter = new StorageMeter(home, async (path: string) => {
    started++;
    await gate;
    const { lstat } = await import("node:fs/promises");
    const st = await lstat(path);
    return { size: { bytes: 5, singleLinkBytes: 0 }, mtimeMs: st.mtimeMs };
  });

  const t0 = Date.now();
  const results = dirs.map((d) => meter.peek(d));
  const elapsed = Date.now() - t0;
  // Should return immediately (not waiting for measurements)
  expect(elapsed).toBeLessThan(500);
  expect(results.every((r) => r.pending)).toBe(true);
  expect(results.every((r) => r.size.bytes === 0)).toBe(true);

  release();
  await waitUntil(() => dirs.every((d) => !meter.peek(d).pending));
  for (const d of dirs) {
    const r = meter.peek(d);
    expect(r.pending).toBe(false);
    expect(r.size.bytes).toBe(5);
  }
  // walks were scheduled (bounded), not all necessarily started before release
  expect(started).toBeGreaterThan(0);
});

test("changed directory is re-measured", async () => {
  const dir = join(home, "wt", "p", "s1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "a.txt"), "hello");
  let calls = 0;
  const meter = new StorageMeter(home, async (path: string) => {
    calls++;
    const { lstat, readdir } = await import("node:fs/promises");
    const { join: j } = await import("node:path");
    let bytes = 0;
    const stack = [path];
    while (stack.length) {
      const d = stack.pop() as string;
      const st = await lstat(d).catch(() => null);
      if (!st || !st.isDirectory()) continue;
      for (const e of await readdir(d, { withFileTypes: true })) {
        const f = j(d, e.name);
        if (e.isDirectory()) stack.push(f);
        else if (e.isFile()) {
          const s = await lstat(f).catch(() => null);
          if (s?.isFile()) bytes += s.size;
        }
      }
    }
    const st = await lstat(path);
    return { size: { bytes, singleLinkBytes: 0 }, mtimeMs: st.mtimeMs };
  });

  const r1 = await meter.measureAndCache(dir);
  expect(r1.size.bytes).toBe(5);
  expect(calls).toBe(1);

  await wait(20);
  writeFileSync(join(dir, "b.txt"), "world!");
  const r2 = await meter.measureAndCache(dir);
  expect(r2.pending).toBe(false);
  expect(r2.size.bytes).toBe(11);
  expect(calls).toBe(2);
});
