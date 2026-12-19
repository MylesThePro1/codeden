import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHECK_OUTPUT_LIMIT, MinecraftSmokeConfig } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { isAlive } from "../src/process/tree";
import { CheckRunner } from "../src/workspace/checks";
import { runMinecraftSmoke } from "../src/workspace/minecraft-smoke";

/**
 * Minecraft smoke checks (#104, review of PR #140) against fake fixtures (tests only —
 * never a real Paper/mod boot): the harness copies the fake server in as the jar and launches
 * it through the fake-java launcher fixture, which records its JVM argv. Covers the safety
 * envelope (EULA gate with no spawn, isolated
 * run dir, confined log, redacted + bounded log), expect/forbid matching, named failures and
 * whole-tree kills (root and grandchild pids).
 */

const fixture = fileURLToPath(new URL("./fixtures/fake-minecraft-server.mjs", import.meta.url));
const fakeJava = fileURLToPath(new URL("./fixtures/fake-java.mjs", import.meta.url));

let dir = "";
let supervisor = new ProcessSupervisor();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-minecraft-smoke-"));
  // The "server jar" in the session tree: a copy of the fake server script.
  copyFileSync(fixture, join(dir, "server.jar"));
  mkdirSync(join(dir, "plugins"), { recursive: true });
  writeFileSync(join(dir, "plugins", "fake-plugin.jar"), "fake plugin jar");
});

afterEach(async () => {
  await supervisor.killAll();
  supervisor = new ProcessSupervisor();
  // A just-killed fake java/server releases its cwd handles a moment after its pid is gone:
  // retry the removal briefly instead of failing the test on that race.
  for (let attempt = 0; dir && attempt < 20; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  dir = "";
});

const config = (extra: Record<string, unknown> = {}) =>
  MinecraftSmokeConfig.parse({
    preset: "paper",
    jar: "server.jar",
    // The fake java launcher receives the JVM argv and runs the copied jar (the fixture).
    java: [process.execPath, fakeJava],
    eula: true,
    heapMb: 512,
    plugins: ["plugins/fake-plugin.jar"],
    ...extra,
  });

const run = (
  extra: Record<string, unknown> = {},
  timeoutMs = 15_000,
  signal?: AbortSignal,
  env?: Record<string, string>,
  maxLogBytes?: number,
) =>
  runMinecraftSmoke({
    supervisor,
    cwd: dir,
    config: config(extra),
    timeoutMs,
    signal,
    env,
    maxLogBytes,
  });

/** The run dir the harness announces in its output. */
const runDirOf = (output: string) => {
  const match = /minecraft smoke \([^)]+\): run dir (.+)/.exec(output);
  expect(match, output).not.toBeNull();
  return (match?.[1] ?? "").trim();
};

/** A pid the fake server (or its grandchild) announced; the check must never leave it alive. */
const pidOf = (output: string, name: string) => {
  const match = new RegExp(`${name} (\\d+)`).exec(output);
  expect(match, output).not.toBeNull();
  return Number(match?.[1]);
};

const recorder = () => join(dir, "argv.json");
const spawnedArgv = () => JSON.parse(readFileSync(recorder(), "utf8")).argv as string[];

describe("Minecraft smoke check (#104 review)", () => {
  it("passes on ready + commands + clean stop line, in an isolated run dir, and files the log", async () => {
    const result = await run(
      {
        commands: ["say smoke ok", "list"],
        expectLog: ["Preparing level"],
      },
      15_000,
      undefined,
      { FAKE_MC_ARGV_FILE: recorder() },
    );
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("Done (0.42s)!");
    expect(result.output).toContain("[fake] got: say smoke ok");
    expect(result.output).toContain("[fake] got: list");
    expect(result.output).toContain("Stopping the server");
    expect(result.output).toContain("server ready and stopped cleanly");

    // The fake java was launched with the heap cap and the copied jar, in the run dir.
    const argv = spawnedArgv();
    expect(argv).toContain("-Xmx512M");
    expect(argv).toContain("-jar");
    expect(argv.at(-1)).toBe("nogui");

    const runDir = runDirOf(result.output);
    expect(runDir.startsWith(join(dir, "run"))).toBe(true);
    expect(existsSync(join(runDir, "server.jar"))).toBe(true);
    expect(existsSync(join(runDir, "plugins", "fake-plugin.jar"))).toBe(true);
    expect(readFileSync(join(runDir, "eula.txt"), "utf8")).toContain("eula=true");
    const properties = readFileSync(join(runDir, "server.properties"), "utf8");
    expect(properties).toMatch(/server-port=\d+/);
    expect(properties).toContain("online-mode=false");
    expect(properties).toContain("server-ip=127.0.0.1");

    // Nothing server-ish was written into the session tree itself.
    expect(existsSync(join(dir, "world"))).toBe(false);
    expect(existsSync(join(dir, "server.properties"))).toBe(false);
    expect(existsSync(join(dir, "eula.txt"))).toBe(false);

    const log = readFileSync(join(runDir, "codeden-minecraft-smoke.log"), "utf8");
    expect(log).toContain("Done (0.42s)!");
    expect(log).toContain("Stopping the server");
    expect(isAlive(pidOf(result.output, "FAKE_MC_PID"))).toBe(false);
  });

  it("refuses to launch anything without eula: true in the project config", async () => {
    const refused = config() as Record<string, unknown>;
    refused.eula = false;
    const result = await runMinecraftSmoke({
      supervisor,
      cwd: dir,
      config: refused as never,
      timeoutMs: 5_000,
      env: { FAKE_MC_ARGV_FILE: recorder() },
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("eula");
    expect(result.output).toMatch(/No server was started/);
    // No-spawn proof: the fake java's argv recorder was never written, nothing is tracked.
    expect(existsSync(recorder())).toBe(false);
    expect(supervisor.list()).toEqual([]);
  });

  it("refuses a client (runClient) config before launching anything", async () => {
    for (const extra of [{ preset: "client" }, { runClient: true }]) {
      const result = await run(extra, 5_000, undefined, { FAKE_MC_ARGV_FILE: recorder() });
      expect(result.exitCode).toBe(1);
      expect(result.output).toMatch(/dedicated server/);
      expect(existsSync(recorder())).toBe(false);
    }
    expect(supervisor.list()).toEqual([]);
  });

  it("names the missing jar, its preset and the fix, without spawning", async () => {
    const result = await run({ jar: "nope.jar" }, 5_000, undefined, {
      FAKE_MC_ARGV_FILE: recorder(),
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("paper");
    expect(result.output).toContain("nope.jar");
    expect(result.output).toMatch(/not found/);
    expect(existsSync(recorder())).toBe(false);
  });

  it("fails when the server exits before reporting ready", async () => {
    const result = await run({ args: ["--early-exit"] });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("before reporting");
    expect(isAlive(pidOf(result.output, "FAKE_MC_PID"))).toBe(false);
  });

  it("kills a server that never reports ready when the check times out", async () => {
    const pidFile = join(dir, "fake.pid");
    // Two node startups (launcher + server) take longer than 1.5 s on a loaded box; the
    // timeout only has to fire after the server is up and not ready.
    const result = await run({ args: ["--never-ready"] }, 6_000, undefined, {
      FAKE_MC_PID_FILE: pidFile,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(existsSync(pidFile), result.output).toBe(true);
    expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
  });

  it("kills the whole tree (root and grandchild) when the server ignores stop", async () => {
    const result = await run({ args: ["--ignore-stop", "--spawn-child"], stopTimeoutSec: 1 });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('sending "stop"');
    expect(result.output).toContain("did not exit within 1s");
    expect(isAlive(pidOf(result.output, "FAKE_MC_PID"))).toBe(false);
    expect(isAlive(pidOf(result.output, "GRANDCHILD_PID"))).toBe(false);
  });

  it("ends cleanly when cancelled while waiting for ready", async () => {
    const abort = new AbortController();
    const pidFile = join(dir, "fake.pid");
    const pending = run({ args: ["--never-ready"] }, 30_000, abort.signal, {
      FAKE_MC_ARGV_FILE: recorder(),
      FAKE_MC_PID_FILE: pidFile,
    });
    // Cancel only once the fake server is actually up, however long startup takes.
    const deadline = Date.now() + 20_000;
    while (!existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(existsSync(pidFile)).toBe(true);
    abort.abort();
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(isAlive(pidOf(result.output, "FAKE_MC_PID"))).toBe(false);
  });

  it("fails on a forbidden log line even when the server stops cleanly", async () => {
    const result = await run({
      args: ["--forbid-line"],
      forbidLog: ["failed to enable"],
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("failed to enable");
    expect(result.output).toMatch(/forbidden/);
    expect(isAlive(pidOf(result.output, "FAKE_MC_PID"))).toBe(false);
  });

  it("fails when an expected log line never appears", async () => {
    const result = await run({ expectLog: ["a line that never appears"] });
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/expected log line.*never appeared/);
    expect(isAlive(pidOf(result.output, "FAKE_MC_PID"))).toBe(false);
  });

  it("fails when the server exits 0 without its clean-stop line", async () => {
    const result = await run({ args: ["--no-stop-line"] });
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/stop line/);
    expect(isAlive(pidOf(result.output, "FAKE_MC_PID"))).toBe(false);
  });

  it("redacts secrets in the log file and the result tail", async () => {
    const result = await run({ args: ["--secret"] });
    expect(result.exitCode).toBe(0);
    expect(result.output).not.toContain("supersecretvalue123");
    expect(result.output).toContain("[redacted]");
    const log = readFileSync(join(runDirOf(result.output), "codeden-minecraft-smoke.log"), "utf8");
    expect(log).not.toContain("supersecretvalue123");
    expect(log).toContain("[redacted]");
  });

  it("bounds the result tail and the log file", async () => {
    const result = await run({ args: ["--spam"] }, 15_000, undefined, undefined, 4096);
    expect(result.exitCode).toBe(0);
    expect(result.output.length).toBeLessThanOrEqual(CHECK_OUTPUT_LIMIT);
    expect(result.truncated).toBe(true);
    // The run-dir line scrolled out of the tail under the spam; the filed-log line names it.
    const logMatch = /log filed at (.+)/.exec(result.output);
    expect(logMatch, result.output.slice(-200)).not.toBeNull();
    const logPath = (logMatch?.[1] ?? "").trim();
    expect(statSync(logPath).size).toBeLessThanOrEqual(4096);
    expect(readFileSync(logPath, "utf8")).toContain("log truncated");
  });

  it("names a port-in-use bind failure with the port and the fix", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const port = (blocker.address() as { port: number }).port;
    try {
      const result = await run({ args: ["--port-bind-fail"], port });
      expect(result.exitCode).toBe(1);
      expect(result.output).toMatch(/already in use/);
      expect(result.output).toContain(String(port));
      expect(result.output).toMatch(/free port/);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("refuses a logFile that escapes the run dir, before spawning or writing", async () => {
    const escaped = config() as Record<string, unknown>;
    escaped.logFile = "../evil.log";
    const result = await runMinecraftSmoke({
      supervisor,
      cwd: dir,
      config: escaped as never,
      timeoutMs: 5_000,
      env: { FAKE_MC_ARGV_FILE: recorder() },
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/logFile/);
    expect(existsSync(recorder())).toBe(false);
    expect(existsSync(join(dir, "evil.log"))).toBe(false);
    expect(existsSync(join(dir, "run", "evil.log"))).toBe(false);
  });

  it("refuses a jar that reaches outside the session folder through a symlink", async () => {
    const outside = mkdtempSync(join(tmpdir(), "codeden-minecraft-outside-"));
    try {
      copyFileSync(fixture, join(outside, "evil.jar"));
      const link = join(dir, "linked.jar");
      try {
        symlinkSync(join(outside, "evil.jar"), link, "file");
      } catch {
        return; // Windows without symlink privilege: the realpath check is covered by construction.
      }
      const result = await run({ jar: "linked.jar" }, 5_000, undefined, {
        FAKE_MC_ARGV_FILE: recorder(),
      });
      expect(result.exitCode).toBe(1);
      expect(result.output).toMatch(/outside the session folder|symlink/);
      expect(existsSync(recorder())).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("the runner rejects a check with both shapes, or neither", async () => {
    const runner = new CheckRunner(supervisor);
    const base = { name: "check.run" as const, sessionId: "s1", cwd: dir, timeoutMs: 1_000 };
    await expect(runner.run({ ...base, command: "echo hi", minecraft: config() })).rejects.toThrow(
      /one of a shell command, a Minecraft smoke check or a game check/,
    );
    await expect(runner.run(base)).rejects.toThrow(
      /needs a command, a Minecraft smoke check or a game check/,
    );
  });
});
