import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreecodeApp } from "../src/freecode/app";

let dir: string;
let exe: string;
let lock: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "freecode-app-"));
  exe = join(dir, "freecode.exe");
  lock = join(dir, "lockfile");
  await writeFile(exe, "");
});
afterEach(() => {
  vi.useRealTimers();
  return rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe("FreecodeApp.hideMinimized", () => {
  it("hides nothing while the app is not running", async () => {
    const run = vi.fn(async (_script: string) => "1");
    const app = new FreecodeApp({ path: exe, lock, run });
    expect(await app.hideMinimized()).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("hides nothing when the app is not installed", async () => {
    const run = vi.fn(async (_script: string) => "1");
    await writeFile(lock, "");
    const app = new FreecodeApp({ path: join(dir, "missing.exe"), lock, run });
    expect(await app.hideMinimized()).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs one script that only hides minimized windows, and reports the count", async () => {
    await writeFile(lock, "");
    const run = vi.fn(async (_script: string) => "1\r\n");
    const app = new FreecodeApp({ path: exe, lock, run });
    expect(await app.hideMinimized()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    const script = run.mock.calls[0]?.[0] ?? "";
    expect(script).toContain("IsIconic");
    expect(script).toContain("ShowWindow");
    expect(script).toContain("-Name freecode");
  });

  it("reports nothing hidden when no window was minimized", async () => {
    await writeFile(lock, "");
    const app = new FreecodeApp({ path: exe, lock, run: async () => "0" });
    expect(await app.hideMinimized()).toBe(false);
  });

  it("ignores a failing or silent runner", async () => {
    await writeFile(lock, "");
    const throws = new FreecodeApp({
      path: exe,
      lock,
      run: async () => {
        throw new Error("no powershell");
      },
    });
    expect(await throws.hideMinimized()).toBe(false);
    const silent = new FreecodeApp({ path: exe, lock, run: async () => "" });
    expect(await silent.hideMinimized()).toBe(false);
  });

  it("retries after a start until a minimized window appears, then stops", async () => {
    vi.useFakeTimers();
    const launched: string[] = [];
    const run = vi.fn(async (_script: string) => "0");
    const app = new FreecodeApp({
      path: exe,
      lock,
      launch: (path) => {
        launched.push(path);
        writeFileSync(lock, "");
      },
      run,
    });
    expect(app.open(1_000_000)).toBe(true);
    expect(launched).toEqual([exe]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(run).toHaveBeenCalledTimes(1);
    run.mockImplementation(async () => "1");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
