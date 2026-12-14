import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProcessRow } from "../src/process/inside";
import { stopWithLeftovers } from "../src/workspace/leftover-processes";
import { setPlatform } from "./helpers";

/**
 * Build-daemon cleanup on a session stop must not be Windows-only: the post-stop table is
 * read on every platform when the folder is the session's own, and the daemons that session
 * started (the runner descendants seen before the stop) are matched against it. The tables
 * are scripted and `process.platform` reads "linux", so the rule is exercised on any host.
 */
let realPlatform = () => {};
beforeAll(() => {
  realPlatform = setPlatform("linux");
});
afterAll(() => realPlatform());

const HOME = join(tmpdir(), "codeden-home-daemons");
const WT = join(HOME, "wt", "demo", "aaaa1111");
const RUNNER = process.pid;
const GRADLE =
  "java -classpath gradle-launcher-8.5.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.5";
const KOTLIN =
  "java -cp kotlin-daemon.jar org.jetbrains.kotlin.daemon.KotlinCompileDaemon --daemon-runFilesPath x";

const row = (pid: number, ppid: number, commandLine: string | null = null): ProcessRow => ({
  pid,
  ppid,
  exe: null,
  commandLine,
  cwd: null,
  startedAt: 1,
});

// Before the stop the agent (300) ran a shell (301) that started the session's Gradle daemon
// (10) and its Kotlin daemon (11). After the stop the agent and shell are gone and, where an
// orphan is adopted, the daemons' parent is no longer the runner's branch.
const before: ProcessRow[] = [
  row(RUNNER, 1),
  row(300, RUNNER),
  row(301, 300),
  row(10, 301, GRADLE),
  row(11, 10, KOTLIN),
];
const after: ProcessRow[] = [row(RUNNER, 1), row(10, 1, GRADLE), row(11, 1, KOTLIN)];

describe("build-daemon cleanup when a session stops off Windows", () => {
  it("reads the post-stop table and ends the session's idle daemons", async () => {
    const state = { stopped: false };
    const killed: number[] = [];
    const ended: number[] = [];
    let asked = 0;
    const ctx = {
      home: HOME,
      supervisor: { list: () => [] },
      cwds: () => new Map([["a", WT]]),
      processes: {
        table: async () => (state.stopped ? after : before),
        kill: async (pid: number) => {
          killed.push(pid);
        },
      },
      builds: {
        status: async () => {
          asked++;
          return "    10 IDLE     8.5";
        },
        kill: async (pid: number) => {
          ended.push(pid);
        },
      },
    };
    await stopWithLeftovers(ctx, "a", async () => {
      state.stopped = true;
    });
    // The Gradle daemon the session started, and its (now adopted) Kotlin daemon, are ended
    // through the builds path — not by the folder rules, which never see them.
    expect([...ended].sort((a, b) => a - b)).toEqual([10, 11]);
    expect(killed).not.toContain(10);
    // Chosen, then re-checked immediately before the kill.
    expect(asked).toBe(2);
  });

  it("ends no daemon when the re-check reports it busy", async () => {
    const state = { stopped: false };
    const ended: number[] = [];
    let asked = 0;
    const ctx = {
      home: HOME,
      supervisor: { list: () => [] },
      cwds: () => new Map([["a", WT]]),
      processes: {
        table: async () => (state.stopped ? after : before),
        kill: async () => {},
      },
      builds: {
        status: async () => (++asked === 1 ? "    10 IDLE     8.5" : "    10 BUSY     8.5"),
        kill: async (pid: number) => {
          ended.push(pid);
        },
      },
    };
    await stopWithLeftovers(ctx, "a", async () => {
      state.stopped = true;
    });
    expect(ended).toEqual([]);
    expect(asked).toBe(2);
  });
});
