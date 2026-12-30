import type { ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { Round } from "../src/process/end";
import type { ProcessRow } from "../src/process/inside";
import { SessionAgent } from "../src/session-agent";

const ROOT_PID = 90_000_000;
const DAEMON_PID = ROOT_PID + 1;
const OUTSIDER_PID = ROOT_PID + 2;
const mainClass = "org.gradle.launcher.daemon.bootstrap.GradleDaemon";

describe("idle build daemons", () => {
  it("ends only its own after five quiet minutes, never while shared or busy", async (test) => {
    const cwd = join(tmpdir(), "codeden-idle-daemon-worktree");
    const agentStartedAt = Date.now();
    const daemonStartedAt = agentStartedAt + 10;
    const java = process.platform === "win32" ? "C:\\Java\\bin\\java.exe" : "/usr/bin/java";
    const rows: ProcessRow[] = [
      {
        pid: process.pid,
        ppid: 1,
        exe: process.execPath,
        commandLine: process.execPath,
        cwd,
        startedAt: agentStartedAt - 100,
      },
      {
        pid: ROOT_PID,
        ppid: process.pid,
        exe: process.execPath,
        commandLine: "claude",
        cwd,
        startedAt: agentStartedAt,
      },
      {
        pid: DAEMON_PID,
        ppid: ROOT_PID,
        exe: java,
        commandLine: `java -Duser.dir=${cwd} ${mainClass}`,
        cwd,
        startedAt: daemonStartedAt,
      },
      {
        // A daemon from another session in the same worktree is not in this agent's tree.
        pid: OUTSIDER_PID,
        ppid: process.pid,
        exe: java,
        commandLine: `java -Duser.dir=${cwd} ${mainClass}`,
        cwd,
        startedAt: agentStartedAt + 20,
      },
    ];
    const round: Round = async () => rows;
    const stopped: ReadonlyMap<number, number>[] = [];
    let scope: "agent" | "worktree" = "worktree";
    const session = new SessionAgent("s1", cwd, {
      scope: () => scope,
      isInWorktree: true,
      servers: [],
      changed: () => {},
      spared: () => [],
      round,
      stopIdleBuildDaemons: async (owned) => {
        stopped.push(new Map(owned));
      },
    });
    session.opened();

    let ended = () => {};
    const child = {
      pid: ROOT_PID,
      spawnargs: [process.execPath, "agent"],
      exitCode: null,
      signalCode: null,
      once: (_event: string, listener: () => void) => {
        ended = listener;
        return child;
      },
    } as unknown as ChildProcess;
    test.onTestFinished(() => ended());
    session.processes.watch(child);

    const base = Date.now();
    await session.tidy(base + 4 * 60_000);
    expect(stopped).toEqual([]);
    await session.tidy(base + 6 * 60_000);
    expect([...((stopped[0] as ReadonlyMap<number, number>) ?? [])]).toEqual([
      [DAEMON_PID, daemonStartedAt],
    ]);

    scope = "agent";
    await session.tidy(base + 12 * 60_000);
    expect(stopped).toHaveLength(1);
    scope = "worktree";
    session.heard({ type: "turn.started", threadId: "t", turnId: "u" } as AgentEvent);
    await session.tidy(base + 18 * 60_000);
    expect(stopped).toHaveLength(1);
    session.heard({ type: "turn.completed", threadId: "t", turnId: "u" } as AgentEvent);
    await session.tidy(base + 24 * 60_000);
    expect(stopped).toHaveLength(2);
    expect([...((stopped[1] as ReadonlyMap<number, number>) ?? [])]).toEqual([
      [DAEMON_PID, daemonStartedAt],
    ]);
  });
});
