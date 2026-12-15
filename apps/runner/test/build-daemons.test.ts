import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDaemonKind,
  buildDaemonsIn,
  chooseBuildDaemons,
  gradleStatus,
  parseGradleDaemonStatus,
  stopBuildDaemons,
} from "../src/process/build-daemons";
import type { ProcessRow } from "../src/process/inside";
import { stopWithLeftovers } from "../src/workspace/leftover-processes";
import { setPlatform } from "./helpers";

const row = (pid: number, commandLine: string | null, ppid = 1): ProcessRow => ({
  pid,
  ppid,
  exe: "C:\\Program Files\\Java\\jdk-21\\bin\\java.exe",
  commandLine,
  cwd: null,
  startedAt: 1,
});

const GRADLE =
  "java -classpath gradle-launcher-8.5.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.5";
const KOTLIN =
  "java -cp kotlin-daemon.jar org.jetbrains.kotlin.daemon.KotlinCompileDaemon --daemon-runFilesPath x";
const rows = [
  row(10, GRADLE),
  row(11, KOTLIN),
  row(12, "java -jar something-else.jar"),
  row(13, "node server.js"),
];

describe("finding build daemons", () => {
  it("tells daemons by their main class, never by the shared java.exe", () => {
    expect(buildDaemonKind(rows[0] as ProcessRow)).toBe("gradle");
    expect(buildDaemonKind(rows[1] as ProcessRow)).toBe("kotlin");
    // Another Java program, and a process with no command line, are not build daemons.
    expect(buildDaemonKind(rows[2] as ProcessRow)).toBeNull();
    expect(buildDaemonKind(row(14, null))).toBeNull();
  });

  it("takes only daemons among the session's own processes", () => {
    expect(buildDaemonsIn(rows, new Set([10, 11, 13]))).toEqual([
      { pid: 10, kind: "gradle" },
      { pid: 11, kind: "kotlin" },
    ]);
    expect(buildDaemonsIn(rows, new Set([12]))).toEqual([]);
  });
});

describe("deciding which daemons to stop", () => {
  it("reads gradle --status", () => {
    const output = [
      "------------------------------------------------------------",
      "Gradle 8.5",
      "------------------------------------------------------------",
      "",
      "Daemon status:",
      "     PID STATUS   INFO",
      "    1234 IDLE     8.5",
      "    5678 BUSY     8.5",
      "    9012 STOPPED  8.2",
      "No Gradle daemons are running.",
    ].join("\r\n");
    expect([...parseGradleDaemonStatus(output)]).toEqual([
      [1234, "idle"],
      [5678, "busy"],
      [9012, "stopped"],
    ]);
  });

  it("stops only the session's idle Gradle daemons", () => {
    const daemons = [
      { pid: 10, kind: "gradle" as const },
      { pid: 11, kind: "kotlin" as const },
    ];
    const states = new Map([
      [10, "idle" as const],
      [20, "idle" as const],
    ]);
    // 20 isn't the session's (not in `daemons`), and Kotlin is never ended on its own.
    expect(chooseBuildDaemons(daemons, states)).toEqual([10]);
  });

  it("stops nothing while any Gradle daemon is busy, since they share Kotlin daemons", () => {
    const daemons = [{ pid: 10, kind: "gradle" as const }];
    expect(
      chooseBuildDaemons(
        daemons,
        new Map([
          [10, "idle" as const],
          [99, "busy" as const],
        ]),
      ),
    ).toEqual([]);
    expect(chooseBuildDaemons(daemons, new Map([[10, "busy" as const]]))).toEqual([]);
  });
});

describe("stopping a session's build daemons", () => {
  const IDLE = "   PID STATUS   INFO\n    10 IDLE     8.5";
  const opts = (over: Partial<Parameters<typeof stopBuildDaemons>[0]> = {}) => ({
    cwd: "/home/me/.codeden/wt/app/abcd1234",
    rows,
    owned: new Set([10, 11]),
    status: async () => IDLE,
    kill: async () => {},
    ...over,
  });

  it("ends an idle Gradle daemon and the session's Kotlin daemon by pid", async () => {
    const killed: number[] = [];
    const stopped = await stopBuildDaemons(
      opts({
        kill: async (pid) => {
          killed.push(pid);
        },
      }),
    );
    expect(stopped).toEqual([10, 11]);
    expect(killed).toEqual([10, 11]);
  });

  it("ends an adopted Kotlin daemon (no longer under the Gradle daemon) by pid", async () => {
    // Both daemons were adopted (parent 1) by the time the session stopped; the Kotlin
    // daemon's tree kill from the Gradle daemon would never reach it, so it goes by pid.
    const adopted = [row(10, GRADLE, 1), row(11, KOTLIN, 1)];
    const killed: number[] = [];
    const stopped = await stopBuildDaemons(
      opts({
        rows: adopted,
        kill: async (pid) => {
          killed.push(pid);
        },
      }),
    );
    expect(stopped).toEqual([10, 11]);
    expect(killed).toEqual([10, 11]);
  });

  it("keeps a standalone Kotlin daemon when no owned Gradle daemon is idle", async () => {
    const killed: number[] = [];
    const kill = async (pid: number) => {
      killed.push(pid);
    };
    // Kotlin only: nothing tells whether a client is using it.
    expect(
      await stopBuildDaemons(opts({ rows: [row(11, KOTLIN)], owned: new Set([11]), kill })),
    ).toEqual([]);
    // Kotlin with an owned Gradle daemon that is not idle: kept too.
    expect(
      await stopBuildDaemons(opts({ status: async () => "    10 BUSY     8.5", kill })),
    ).toEqual([]);
    expect(killed).toEqual([]);
  });

  it("never ends a busy daemon", async () => {
    const killed: number[] = [];
    expect(
      await stopBuildDaemons(
        opts({
          status: async () => "    10 IDLE     8.5\n    11 BUSY     8.5",
          kill: async (pid) => {
            killed.push(pid);
          },
        }),
      ),
    ).toEqual([]);
    expect(killed).toEqual([]);
  });

  it("re-checks the status immediately before killing and keeps a daemon that turned busy", async () => {
    let asked = 0;
    const status = async () => {
      asked++;
      return asked === 1 ? IDLE : "    10 BUSY     8.5";
    };
    const killed: number[] = [];
    expect(
      await stopBuildDaemons(
        opts({
          status,
          kill: async (pid) => {
            killed.push(pid);
          },
        }),
      ),
    ).toEqual([]);
    expect(asked).toBe(2);
    expect(killed).toEqual([]);
  });

  it("keeps every daemon when the confirming status read fails or drops the pid", async () => {
    const killed: number[] = [];
    const kill = async (pid: number) => {
      killed.push(pid);
    };
    const sequence = (readings: (string | null)[]) => {
      let at = 0;
      return async () => readings[Math.min(at++, readings.length - 1)] ?? null;
    };
    expect(await stopBuildDaemons(opts({ status: sequence([IDLE, null]), kill }))).toEqual([]);
    expect(
      await stopBuildDaemons(opts({ status: sequence([IDLE, "    99 IDLE     8.5"]), kill })),
    ).toEqual([]);
    expect(
      await stopBuildDaemons(
        opts({
          status: async () => {
            throw new Error("wrapper failed");
          },
          kill,
        }),
      ),
    ).toEqual([]);
    expect(killed).toEqual([]);
  });

  it("asks for the daemon states only when a Gradle daemon is the session's", async () => {
    let asked = 0;
    const status = async () => {
      asked++;
      return IDLE;
    };
    expect(await stopBuildDaemons(opts({ status }))).toEqual([10, 11]);
    // Once to choose, once to confirm immediately before killing.
    expect(asked).toBe(2);
    expect(
      await stopBuildDaemons(opts({ rows: [row(11, KOTLIN)], owned: new Set([11]), status })),
    ).toEqual([]);
    expect(asked).toBe(2);
  });

  it("stops nothing when the wrapper can't say", async () => {
    expect(await stopBuildDaemons(opts({ status: async () => null }))).toEqual([]);
  });
});

describe("reading gradle --status through the wrapper", () => {
  it("resolves null when the wrapper exits with an error, even with IDLE output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codeden-gradle-status-"));
    try {
      const windows = process.platform === "win32";
      const file = join(dir, windows ? "gradlew.bat" : "gradlew");
      const script = (code: number) =>
        windows
          ? `@echo     10 IDLE     8.5\r\n@exit /b ${code}\r\n`
          : `#!/bin/sh\necho "    10 IDLE     8.5"\nexit ${code}\n`;
      writeFileSync(file, script(0));
      if (!windows) chmodSync(file, 0o755);
      // A clean run's output is used.
      expect(await gradleStatus(dir)).toContain("10 IDLE");
      // The same output with a failing wrapper is unreadable, never parsed for kills.
      writeFileSync(file, script(1));
      if (!windows) chmodSync(file, 0o755);
      expect(await gradleStatus(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("stopping a session's build daemons through stopWithLeftovers", () => {
  const RUNNER = process.pid;
  const home = join(tmpdir(), "codeden-build-daemons-home");
  const wtA = join(home, "wt", "demo", "aaaa1111");
  const wtB = join(home, "wt", "demo", "bbbb2222");
  const daemonRow = (pid: number, ppid: number, line: string): ProcessRow => ({
    pid,
    ppid,
    exe: "java",
    commandLine: line,
    cwd: null,
    startedAt: 1000 + pid,
  });

  it("stops idle daemons on Linux and macOS rules, where there is no cut-off set", async () => {
    // The daemon tables are scripted and `process.platform` reads linux, so the rule is
    // the POSIX one on every host: ownership is the runner descendants seen before the stop.
    const restore = setPlatform("linux");
    try {
      const before = [
        daemonRow(RUNNER, 1, "runner"),
        daemonRow(300, RUNNER, "agent"),
        daemonRow(10, 300, GRADLE),
        daemonRow(11, 10, KOTLIN),
      ];
      // After the stop the agent is gone and both daemons were adopted by init (parent 1).
      const after = [
        daemonRow(RUNNER, 1, "runner"),
        daemonRow(10, 1, GRADLE),
        daemonRow(11, 1, KOTLIN),
      ];
      const state = { stopped: false };
      const leftoverKills: number[] = [];
      const daemonKills: number[] = [];
      let asked = 0;
      await stopWithLeftovers(
        {
          home,
          supervisor: { list: () => [] },
          cwds: () => new Map([["a", wtA]]),
          processes: {
            table: async () => (state.stopped ? after : before),
            kill: async (pid: number) => {
              leftoverKills.push(pid);
            },
          },
          builds: {
            status: async () => {
              asked++;
              return "    10 IDLE     8.5";
            },
            kill: async (pid: number) => {
              daemonKills.push(pid);
            },
          },
        },
        "a",
        async () => {
          state.stopped = true;
        },
      );
      expect(daemonKills).toEqual([10, 11]);
      expect(asked).toBe(2);
      expect(leftoverKills).toEqual([]);
    } finally {
      restore();
    }
  });

  it("skips build-daemon cleanup on Windows when another stop overlaps", async () => {
    const restore = setPlatform("win32");
    try {
      const before = [
        daemonRow(RUNNER, 1, "runner"),
        daemonRow(300, RUNNER, "agent-a"),
        daemonRow(400, RUNNER, "agent-b"),
        daemonRow(10, 300, GRADLE),
        daemonRow(20, 400, GRADLE),
      ];
      const after = [before[0], before[3], before[4]] as ProcessRow[];
      const state = { stopped: false };
      const daemonKills: number[] = [];
      let asked = 0;
      const ctx = {
        home,
        supervisor: { list: () => [] },
        cwds: () =>
          new Map([
            ["a", wtA],
            ["b", wtB],
          ]),
        processes: {
          table: async () => (state.stopped ? after : before),
          kill: async () => {},
        },
        builds: {
          status: async () => {
            asked++;
            return "    10 IDLE     8.5\n    20 IDLE     8.5";
          },
          kill: async (pid: number) => {
            daemonKills.push(pid);
          },
        },
      };
      await stopWithLeftovers(ctx, "a", () =>
        stopWithLeftovers(ctx, "b", async () => {
          state.stopped = true;
        }),
      );
      expect(daemonKills).toEqual([]);
      expect(asked).toBe(0);
    } finally {
      restore();
    }
  });
});
