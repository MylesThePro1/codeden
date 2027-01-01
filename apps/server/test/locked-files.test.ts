import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerRecord, SandboxSummary } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { RunnerLimits } from "../src/execution/limits";
import { writeJsonFile } from "../src/json-file";
import { orWhileLocked, UnreadableFileError } from "../src/json-file-retry";
import { readLiveRunnerLock } from "../src/runner/lock";
import { pruneInstalled, readPointer } from "../src/services/updates/app-dir";
import { takeUpdateResult } from "../src/services/updates/last-result";
import { SettingsStore } from "../src/settings-store";
import { loadUserJsonFile } from "../src/user-json-file";
import { removeTree } from "./support/remove-tree";

// What Windows does while a virus scan or a backup holds a file: reads fail with EBUSY and a rename
// over it with EPERM, for a while (`until`) or for good (`forever`). Time is `clock`, which only
// the retries' waits move, so no test really waits.
const locks = vi.hoisted(() => ({
  clock: 0,
  until: new Map<string, number>(),
  forever: new Set<string>(),
  reads: new Map<string, number>(),
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const hold = (file: unknown, code: string) => {
    const name = String(file);
    if (locks.forever.has(name) || locks.clock < (locks.until.get(name) ?? 0))
      throw Object.assign(new Error(`${code}: resource busy or locked, ${name}`), { code });
  };
  return {
    ...fs,
    readFileSync: ((...args: Parameters<typeof fs.readFileSync>) => {
      const name = String(args[0]);
      locks.reads.set(name, (locks.reads.get(name) ?? 0) + 1);
      hold(name, "EBUSY");
      return fs.readFileSync(...args);
    }) as typeof fs.readFileSync,
    renameSync: ((from: string, to: string) => {
      hold(to, "EPERM");
      fs.renameSync(from, to);
    }) as typeof fs.renameSync,
  };
});

let dir: string;
let settings: string;
let ledger: string;
const month = new Date().toISOString().slice(0, 7);
const LEDGER = `${JSON.stringify({
  r1: { backend: "upstash-box", start: null, ms: 60_000, month, startedMonth: month },
})}\n`;
const boxMinutes = (limits: RunnerLimits) =>
  limits.usage().find((entry) => entry.backend === "upstash-box")?.activeMinutes;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-locked-"));
  settings = join(dir, "settings.json");
  ledger = join(dir, "runner-usage.json");
  writeFileSync(settings, JSON.stringify({ appearance: { theme: "light" } }));
  writeFileSync(ledger, LEDGER);
  vi.spyOn(Atomics, "wait").mockImplementation((...args: Parameters<typeof Atomics.wait>) => {
    locks.clock += args[3] ?? 0;
    return "timed-out";
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  locks.until.clear();
  locks.forever.clear();
  locks.reads.clear();
  await removeTree(dir);
});

describe("files another program holds", () => {
  it("reads settings and the spending ledger again after a lock of 200 ms", () => {
    locks.until.set(settings, locks.clock + 200);
    const store = new SettingsStore(settings);
    expect(store.get().appearance.theme).toBe("light");
    expect(store.reset).toBeNull();

    locks.until.set(ledger, locks.clock + 200);
    expect(boxMinutes(new RunnerLimits(undefined, dir))).toBe(1);
    expect(locks.reads.get(settings)).toBeGreaterThan(1);
    expect(locks.reads.get(ledger)).toBeGreaterThan(1);
    expect(readdirSync(dir).sort()).toEqual(["runner-usage.json", "settings.json"]);
  });

  it("names a file locked for good, writes nothing over it and starts no paid runner", () => {
    locks.forever.add(settings);
    expect(() => new SettingsStore(settings)).toThrow(/settings\.json \(EBUSY\)/);
    expect(() => readLiveRunnerLock(settings)).toThrow(UnreadableFileError);
    // The loop that waits for the runner's lock file asks again instead.
    expect(orWhileLocked(() => readLiveRunnerLock(settings))).toBeUndefined();

    const running = `${JSON.stringify({
      r1: { backend: "upstash-box", start: Date.now() - 60_000, ms: 0, month, startedMonth: month },
    })}\n`;
    writeFileSync(ledger, running);
    locks.forever.add(ledger);
    const limits = new RunnerLimits(undefined, dir);
    expect(() => limits.check("upstash-box", [], true)).toThrow(/runner-usage\.json \(EBUSY\)/);
    expect(() => limits.check("docker", [], true)).not.toThrow();
    limits.record("r1", "upstash-box", false);

    locks.forever.clear();
    expect(readdirSync(dir).sort()).toEqual(["runner-usage.json", "settings.json"]);
    expect(readFileSync(ledger, "utf8")).toBe(running);
    // A check of any runner reads it again and applies the stop made meanwhile.
    expect(() => limits.check("docker", [], true)).not.toThrow();
    expect(limits.paused("r1")).toBe(true);
    const saved = JSON.parse(readFileSync(ledger, "utf8"));
    expect(saved.r1).toMatchObject({ start: null, ms: expect.any(Number) });
    expect(saved.r1.ms).toBeGreaterThan(0);
    expect(() => limits.check("upstash-box", [], true)).not.toThrow();

    // So does the next record, which comes after the ones made meanwhile.
    locks.forever.add(ledger);
    const later = new RunnerLimits(undefined, dir);
    later.record("r2", "docker", true);
    locks.forever.clear();
    later.record("r3", "docker", false);
    const again = JSON.parse(readFileSync(ledger, "utf8"));
    expect(again.r2.start).not.toBeNull();
    expect(again.r3).toMatchObject({ backend: "docker", start: null });

    // A cost sample taken after a lock at start-up clears counts.
    locks.forever.add(ledger);
    const sampled = new RunnerLimits(undefined, dir);
    locks.forever.clear();
    sampled.observe(
      [{ id: "r1", backend: "upstash-box", sandboxRef: "box-1" } as RunnerRecord],
      [{ container: "box-1", computeUsd: 2 } as SandboxSummary],
    );
    expect(JSON.parse(readFileSync(ledger, "utf8")).r1.usd).toBe(2);

    // A damaged one, not JSON or not a ledger, counts the same: no paid runner, no write.
    for (const damaged of ["{", `${JSON.stringify({ r9: { backend: "gpu" } })}\n`]) {
      writeFileSync(ledger, damaged);
      const refusing = new RunnerLimits(undefined, dir);
      for (let i = 0; i < 2; i++) {
        expect(() => refusing.check("upstash-box", [], true)).toThrow(
          /runner-usage\.json is not a valid spending ledger/,
        );
      }
      expect(() => refusing.check("docker", [], true)).not.toThrow();
      refusing.record("r4", "docker", false);
      expect(readFileSync(ledger, "utf8")).toBe(damaged);
    }
  });

  it("takes a locked update pointer for none and prunes no version meanwhile", () => {
    const app = join(dir, "app");
    for (const version of ["0.1.0", "0.2.0"]) mkdirSync(join(app, version), { recursive: true });
    const pointer = join(app, "current.json");
    const updatedAt = new Date().toISOString();
    writeFileSync(pointer, JSON.stringify({ version: "0.2.0", previous: "0.1.0", updatedAt }));
    const result = join(app, "last-update.json");
    writeFileSync(result, JSON.stringify({ from: "0.1.0", to: "0.2.0", ok: false }));
    locks.forever.add(pointer);
    locks.forever.add(result);
    expect(readPointer(dir)).toBeNull();
    expect(takeUpdateResult(dir)).toBeNull();
    expect(pruneInstalled(dir)).toEqual([]);
    expect(readdirSync(app).sort()).toEqual(["0.1.0", "0.2.0", "current.json", "last-update.json"]);
  });

  it("reads a missing file once and gives the defaults", () => {
    const missing = join(dir, "usage.json");
    const { value, reset } = loadUserJsonFile(missing, z.object({ n: z.number().default(3) }));
    expect(value).toEqual({ n: 3 });
    expect(reset).toBeNull();
    expect(locks.reads.get(missing)).toBe(1);
  });

  it("keeps the old file whole and no temporary file when a save fails for good", () => {
    locks.forever.add(settings);
    expect(() => writeJsonFile(settings, { appearance: { theme: "dark" } })).toThrow(/EPERM/);
    locks.forever.clear();
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ appearance: { theme: "light" } });
    expect(readdirSync(dir).sort()).toEqual(["runner-usage.json", "settings.json"]);
  });
});
