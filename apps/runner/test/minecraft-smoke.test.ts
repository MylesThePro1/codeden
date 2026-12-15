import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MinecraftSmokeConfig } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { isAlive } from "../src/process/tree";
import { runMinecraftSmoke } from "../src/workspace/minecraft-smoke";

/**
 * Minecraft smoke checks (#104) against a fake server fixture (tests only — never a real
 * Paper/mod boot): ready → stop → clean exit passes and files its log; never ready, ignoring
 * stop, exiting early and cancellation all fail or end the check with no process left alive.
 */

const stub = fileURLToPath(new URL("./fixtures/fake-minecraft-server.mjs", import.meta.url));

let dir = "";
let supervisor = new ProcessSupervisor();

afterEach(async () => {
  await supervisor.killAll();
  supervisor = new ProcessSupervisor();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

const config = (flags: string[] = [], extra: Record<string, unknown> = {}) =>
  MinecraftSmokeConfig.parse({
    command: [process.execPath, stub, ...flags],
    ...extra,
  });

/** The fake server's pid, as it announces itself; the check must never leave it alive. */
const fakePid = (output: string) => {
  const match = /FAKE_MC_PID (\d+)/.exec(output);
  expect(match, output).not.toBeNull();
  return Number(match?.[1]);
};

const run = (
  flags: string[],
  extra: Record<string, unknown>,
  timeoutMs = 15_000,
  signal?: AbortSignal,
  env?: Record<string, string>,
) => {
  dir ||= mkdtempSync(join(tmpdir(), "codeden-minecraft-smoke-"));
  return runMinecraftSmoke({
    supervisor,
    cwd: dir,
    config: config(flags, extra),
    timeoutMs,
    signal,
    env,
  });
};

describe("Minecraft smoke check (#104)", () => {
  it("passes on ready + stop, files the full log and leaves no process alive", async () => {
    const result = await run([], {});
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.cancelled).toBe(false);
    expect(result.output).toContain("Done (0.42s)!");
    expect(result.output).toContain("Stopping the server");
    expect(result.output).toContain("server ready and stopped cleanly");
    const logPath = join(dir, "logs", "codeden-minecraft-smoke.log");
    expect(existsSync(logPath)).toBe(true);
    const log = readFileSync(logPath, "utf8");
    expect(log).toContain("Done (0.42s)!");
    expect(log).toContain("Stopping the server");
    expect(isAlive(fakePid(result.output))).toBe(false);
  });

  it("fails when the server exits before reporting ready", async () => {
    const result = await run(["--early-exit"], {});
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("before reporting");
    expect(isAlive(fakePid(result.output))).toBe(false);
  });

  it("kills a server that never reports ready when the check times out", async () => {
    const result = await run(["--never-ready"], {}, 1_500);
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.output).toContain("timed out");
    expect(isAlive(fakePid(result.output))).toBe(false);
  });

  it("kills and fails a server that ignores the stop command", async () => {
    const result = await run(["--ignore-stop"], { stopTimeoutSec: 1 });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('sending "stop"');
    expect(result.output).toContain("did not exit within 1s");
    expect(isAlive(fakePid(result.output))).toBe(false);
  });

  it("ends cleanly when cancelled while waiting for ready", async () => {
    const abort = new AbortController();
    // The stub writes its pid file as its first action: cancel only once it is actually up,
    // however long its startup takes on a busy machine.
    dir = mkdtempSync(join(tmpdir(), "codeden-minecraft-smoke-"));
    const pidFile = join(dir, "fake.pid");
    const pending = run(["--never-ready"], {}, 30_000, abort.signal, {
      FAKE_MC_PID_FILE: pidFile,
    });
    const deadline = Date.now() + 20_000;
    while (!existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(existsSync(pidFile)).toBe(true);
    abort.abort();
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
  });

  it("fails without spawning when the server folder does not exist", async () => {
    const result = await run([], { cwd: "no-such-folder" });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("does not exist");
  });
});
