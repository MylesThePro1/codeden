import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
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
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

it("opens nothing when the app is not installed", () => {
  const launched: string[] = [];
  const app = new FreecodeApp({
    path: join(dir, "missing.exe"),
    lock,
    launch: (p) => launched.push(p),
  });
  expect(app.open()).toBe(false);
  expect(launched).toEqual([]);
});

it("opens nothing when the app is already running", async () => {
  await writeFile(lock, "");
  const launched: string[] = [];
  const app = new FreecodeApp({ path: exe, lock, launch: (p) => launched.push(p) });
  expect(app.open()).toBe(false);
  expect(launched).toEqual([]);
});

it("opens the app when it is closed, but only once", () => {
  const launched: string[] = [];
  const app = new FreecodeApp({ path: exe, lock, launch: (p) => launched.push(p) });
  expect(app.open()).toBe(true);
  expect(app.open()).toBe(false);
  expect(launched).toEqual([exe]);
});
