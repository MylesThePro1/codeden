import { describe, expect, it } from "vitest";
import {
  buildDaemonKind,
  buildDaemonsIn,
  chooseBuildDaemons,
  parseGradleDaemonStatus,
  stopBuildDaemons,
} from "../src/process/build-daemons";
import type { ProcessRow } from "../src/process/inside";

const row = (pid: number, commandLine: string | null): ProcessRow => ({
  pid,
  ppid: 1,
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

  it("ends an idle Gradle daemon with its tree (the Kotlin daemon under it)", async () => {
    const killed: number[] = [];
    const stopped = await stopBuildDaemons(
      opts({
        kill: async (pid) => {
          killed.push(pid);
        },
      }),
    );
    expect(stopped).toEqual([10]);
    expect(killed).toEqual([10]);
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

  it("asks for the daemon states only when a Gradle daemon is the session's", async () => {
    let asked = 0;
    const status = async () => {
      asked++;
      return IDLE;
    };
    expect(await stopBuildDaemons(opts({ status }))).toEqual([10]);
    expect(asked).toBe(1);
    expect(
      await stopBuildDaemons(opts({ rows: [row(11, KOTLIN)], owned: new Set([11]), status })),
    ).toEqual([]);
    expect(asked).toBe(1);
  });

  it("stops nothing when the wrapper can't say", async () => {
    expect(await stopBuildDaemons(opts({ status: async () => null }))).toEqual([]);
  });
});
