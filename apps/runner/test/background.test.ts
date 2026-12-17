import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerEvent } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { isAlive, waitForExit } from "../src/process/tree";
import { BackgroundRegistry } from "../src/workspace/background";

let dir: string;
let supervisor: ProcessSupervisor;
let registry: BackgroundRegistry;
let events: RunnerEvent[];

/** A command that runs for a minute; its child writes the child's pid to the file it is named. */
const sleeper = (pidFile: string) => `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
console.log("child " + child.pid);
setTimeout(() => {}, 60000);
`;

const script = (name: string, body: string): string => {
  const file = join(dir, name);
  writeFileSync(file, body);
  return `"${process.execPath}" ${file}`;
};

const completed = (id: string) =>
  events.find((e) => e.kind === "background.completed" && e.command.id === id);

async function until<T>(probe: () => T | undefined, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-bg-"));
  supervisor = new ProcessSupervisor();
  events = [];
  registry = new BackgroundRegistry(supervisor, (e) => events.push(e));
});

afterEach(async () => {
  await registry.killAll().catch(() => undefined);
  await supervisor.killAll().catch(() => undefined);
  // A just-killed process can hold the folder a moment longer on Windows.
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

describe("background commands on the runner (#86)", () => {
  it("runs to completion and reports its output, exit code and end", async () => {
    const command = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: script("done.js", `console.log("all done"); process.exit(0);`),
      label: "done",
    });
    expect(command.state).toBe("running");
    expect(command.pid).toBeGreaterThan(0);

    const event = await until(() => completed(command.id));
    if (event.kind !== "background.completed") throw new Error("wrong event");
    expect(event.command).toMatchObject({ state: "completed", exitCode: 0, label: "done" });
    expect(event.output).toContain("all done");
    expect(event.command.endedAt).toBeTruthy();

    const polled = registry.poll("s1", command.id);
    expect(polled).toMatchObject({ state: "completed", exitCode: 0, outputChars: 9 });
    expect(() => registry.poll("s2", command.id)).toThrow(/No background command/);
  });

  it("reports a failing exit code", async () => {
    const command = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: script("fail.js", `console.error("boom"); process.exit(3);`),
    });
    const event = await until(() => completed(command.id));
    if (event.kind !== "background.completed") throw new Error("wrong event");
    expect(event.command.state).toBe("failed");
    expect(event.command.exitCode).toBe(3);
    expect(event.output).toContain("boom");
  });

  it("stop kills the whole tree: no survivor shell or child, by pid", async () => {
    const pidFile = join(dir, "child.pid");
    const command = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: script("sleep.js", sleeper(pidFile)),
    });
    const childPid = Number(
      await until(() => {
        try {
          // Empty while the sleeper's write is in flight.
          return readFileSync(pidFile, "utf8").trim() || undefined;
        } catch {
          return undefined;
        }
      }),
    );
    expect(childPid).toBeGreaterThan(0);
    expect(isAlive(command.pid as number)).toBe(true);
    expect(isAlive(childPid)).toBe(true);

    const stopped = await registry.stop("s1", command.id);
    expect(stopped.state).toBe("stopped");
    expect(await waitForExit(command.pid as number, 10_000)).toBe(true);
    expect(await waitForExit(childPid, 10_000)).toBe(true);

    const event = await until(() => completed(command.id));
    if (event.kind !== "background.completed") throw new Error("wrong event");
    expect(event.command.state).toBe("stopped");
  });

  it("refuses a third concurrent command, naming the cap", async () => {
    const cmd = script("sleep.js", `setTimeout(() => {}, 60000);`);
    registry.start({ name: "background.start", sessionId: "s1", cwd: dir, command: cmd });
    registry.start({ name: "background.start", sessionId: "s1", cwd: dir, command: cmd });
    expect(() =>
      registry.start({ name: "background.start", sessionId: "s1", cwd: dir, command: cmd }),
    ).toThrow(/at most 2 concurrent per session/);
    // Another session has its own two.
    registry.start({ name: "background.start", sessionId: "s2", cwd: dir, command: cmd });
    // And the busy cap names itself too.
    expect(() =>
      registry.start({
        name: "background.start",
        sessionId: "s2",
        cwd: dir,
        command: cmd,
        limit: 1,
      }),
    ).toThrow(/at most 1 concurrent per session.*machine is busy/);
  });

  it("refuses past the box-wide lane, naming the global bound", async () => {
    const cmd = script("sleep.js", `setTimeout(() => {}, 60000);`);
    const base = { name: "background.start" as const, cwd: dir, command: cmd, globalLimit: 2 };
    registry.start({ ...base, sessionId: "s1" });
    registry.start({ ...base, sessionId: "s2" });
    // A third session, under its own per-session cap, hits the machine-wide lane instead.
    expect(() => registry.start({ ...base, sessionId: "s3" })).toThrow(
      /at most 2 background commands on this machine.*box-wide/,
    );
    // The per-session refusal still names its own cap first for a session at its limit.
    expect(() => registry.start({ ...base, sessionId: "s1", globalLimit: 99, limit: 1 })).toThrow(
      /at most 1 concurrent per session/,
    );
  });

  it("shutdown kills every tree, and a restarted registry knows nothing (no phantom)", async () => {
    const pidFile = join(dir, "child.pid");
    const command = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: script("sleep.js", sleeper(pidFile)),
    });
    const childPid = Number(
      await until(() => {
        try {
          // Empty while the sleeper's write is in flight.
          return readFileSync(pidFile, "utf8").trim() || undefined;
        } catch {
          return undefined;
        }
      }),
    );
    expect(isAlive(command.pid as number)).toBe(true);

    await registry.killAll();
    expect(await waitForExit(command.pid as number, 10_000)).toBe(true);
    expect(await waitForExit(childPid, 10_000)).toBe(true);

    // The restarted runner's registry is empty: no phantom command answers a poll.
    const restarted = new BackgroundRegistry(supervisor, (e) => events.push(e));
    expect(restarted.list()).toEqual([]);
    expect(() => restarted.poll("s1", command.id)).toThrow(/No background command/);
  });

  it("stopping a running command kills a grandchild whose parent already exited", async () => {
    // spawn.js starts grandchild G, lingers (so a snapshot remembers G), then exits;
    // the shell moves on to long.js, so the command is still running when G is orphaned
    // (its parent id names a dead process — unreachable from the shell's pid at stop).
    const grandchildFile = join(dir, "grandchild.pid");
    const spawn = script(
      "spawn.js",
      `
const { spawn } = require("node:child_process");
const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
  stdio: "ignore",
  detached: true,
});
g.unref();
require("node:fs").writeFileSync(${JSON.stringify(grandchildFile)}, String(g.pid));
require("node:fs").writeFileSync(${JSON.stringify(join(dir, "spawn.pid"))}, String(process.pid));
console.log("spawned");
setTimeout(() => {}, 8000);
`,
    );
    const long = script("long.js", `setTimeout(() => {}, 60000);`);
    const command = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: `${spawn} && ${long}`,
      label: "chained",
    });
    const readPid = (file: string) =>
      until(() => {
        try {
          return readFileSync(file, "utf8").trim() || undefined;
        } catch {
          return undefined;
        }
      }, 30_000);
    const grandchildPid = Number(await readPid(grandchildFile));
    const intermediatePid = Number(await readPid(join(dir, "spawn.pid")));
    expect(isAlive(grandchildPid)).toBe(true);

    // The snapshot remembers G while its parent still lives…
    const entries = (registry as unknown as { entries: Map<string, { seen: Set<number> }> })
      .entries;
    await until(
      () => (entries.get(command.id)?.seen.has(grandchildPid) ? true : undefined),
      90_000,
    );
    // …then the intermediate exits and the command runs on without it.
    expect(await waitForExit(intermediatePid, 30_000)).toBe(true);
    expect(registry.poll("s1", command.id).state).toBe("running");
    expect(isAlive(grandchildPid)).toBe(true);

    const stopped = await registry.stop("s1", command.id);
    expect(stopped.state).toBe("stopped");
    expect(await waitForExit(command.pid as number, 10_000)).toBe(true);
    expect(await waitForExit(grandchildPid, 10_000)).toBe(true);
  });

  it("a session stop kills its trees, and what a finished command left running", async () => {
    const pidFile = join(dir, "child.pid");
    const running = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: script("sleep.js", sleeper(pidFile)),
    });
    const childPid = Number(
      await until(() => {
        try {
          // Empty while the sleeper's write is in flight.
          return readFileSync(pidFile, "utf8").trim() || undefined;
        } catch {
          return undefined;
        }
      }),
    );

    // A finished command whose detached child outlives it: the intermediate process
    // stays alive until the test releases it (letting a snapshot remember the child —
    // a process-table read can take seconds on a busy machine), then exits.
    const releaseFile = join(dir, "release");
    const orphan = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: script(
        "orphan.js",
        `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
  stdio: "ignore",
  detached: true,
});
child.unref();
require("node:fs").writeFileSync(${JSON.stringify(join(dir, "orphan.pid"))}, String(child.pid));
console.log("left behind");
const timer = setInterval(() => {
  if (require("node:fs").existsSync(${JSON.stringify(releaseFile)})) clearInterval(timer);
}, 200);
`,
      ),
    });
    const orphanPid = Number(
      await until(() => {
        try {
          return readFileSync(join(dir, "orphan.pid"), "utf8").trim() || undefined;
        } catch {
          return undefined;
        }
      }),
    );
    expect(isAlive(orphanPid)).toBe(true);
    // Until the registry's snapshot has remembered the orphan by pid.
    const entries = (registry as unknown as { entries: Map<string, { seen: Set<number> }> })
      .entries;
    await until(() => (entries.get(orphan.id)?.seen.has(orphanPid) ? true : undefined), 90_000);
    writeFileSync(releaseFile, "");
    const done = await until(() => completed(orphan.id), 90_000);
    if (done.kind !== "background.completed") throw new Error("wrong event");
    expect(done.command.state).toBe("completed");
    expect(isAlive(orphanPid)).toBe(true);

    const stopped = await registry.stopSession("s1");
    expect(stopped).toBe(1); // only the sleeper was still running
    expect(await waitForExit(running.pid as number, 10_000)).toBe(true);
    expect(await waitForExit(childPid, 10_000)).toBe(true);
    if (process.platform === "win32") {
      // The orphan still names the exited shell as its parent: found by start time (#412).
      expect(await waitForExit(orphanPid, 10_000)).toBe(true);
    } else {
      // POSIX: a detached orphan left its group with it; the supervisor's tracked shell is
      // gone, and the orphan (its own group leader) is ended here so nothing is left behind.
      spawn("kill", ["-9", String(orphanPid)]);
      expect(await waitForExit(orphanPid, 10_000)).toBe(true);
    }
  });

  it("a timeout kills the tree and reports timed_out", async () => {
    const command = registry.start({
      name: "background.start",
      sessionId: "s1",
      cwd: dir,
      command: script("sleep.js", `setTimeout(() => {}, 60000);`),
      timeoutMs: 400,
      label: "slow",
    });
    const event = await until(() => completed(command.id));
    if (event.kind !== "background.completed") throw new Error("wrong event");
    expect(event.command.state).toBe("timed_out");
    expect(event.command.exitCode).toBeNull();
    expect(await waitForExit(command.pid as number, 10_000)).toBe(true);
  });

  it("refuses a folder that is gone", () => {
    expect(() =>
      registry.start({
        name: "background.start",
        sessionId: "s1",
        cwd: join(dir, "gone"),
        command: "echo hi",
      }),
    ).toThrow(/does not exist/);
  });
});
