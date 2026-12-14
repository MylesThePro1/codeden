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

  it("ends an idle Gradle daemon and the session's Kotlin daemon with it", async () => {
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

  it("ends an adopted Kotlin daemon the session started, even outside the Gradle daemon's tree", async () => {
    // Adopted: its parent is no longer the Gradle daemon (10) — init's pid here. A tree kill
    // of 10 alone would miss it, so the session's own Kotlin daemon is ended by pid too.
    const adopted = [row(10, GRADLE), { ...row(11, KOTLIN), ppid: 1 }];
    const killed: number[] = [];
    expect(
      await stopBuildDaemons(
        opts({
          rows: adopted,
          kill: async (pid) => {
            killed.push(pid);
          },
        }),
      ),
    ).toEqual([10, 11]);
    expect(killed).toEqual([10, 11]);
  });

  it("does not end a Kotlin daemon that is not the session's, even beside its idle Gradle daemon", async () => {
    const killed: number[] = [];
    expect(
      await stopBuildDaemons(
        opts({
          owned: new Set([10]),
          kill: async (pid) => {
            killed.push(pid);
          },
        }),
      ),
    ).toEqual([10]);
    expect(killed).toEqual([10]);
  });

  it("keeps a standalone Kotlin daemon of the session's when no Gradle daemon of its is stopped", async () => {
    const killed: number[] = [];
    expect(
      await stopBuildDaemons(
        opts({
          rows: [row(11, KOTLIN)],
          owned: new Set([11]),
          kill: async (pid) => {
            killed.push(pid);
          },
        }),
      ),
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

  it("asks for the daemon states only when a Gradle daemon is the session's, then re-checks before killing", async () => {
    let asked = 0;
    const status = async () => {
      asked++;
      return IDLE;
    };
    expect(await stopBuildDaemons(opts({ status }))).toEqual([10, 11]);
    // Once to choose, once immediately before the kill (the busy re-check).
    expect(asked).toBe(2);
    expect(
      await stopBuildDaemons(opts({ rows: [row(11, KOTLIN)], owned: new Set([11]), status })),
    ).toEqual([]);
    expect(asked).toBe(2);
  });

  it("ends nothing when a daemon turned busy between the status reads", async () => {
    const killed: number[] = [];
    let asked = 0;
    const status = async () => (++asked === 1 ? IDLE : "    10 BUSY     8.5");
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
    expect(killed).toEqual([]);
    expect(asked).toBe(2);
  });

  it("ends nothing when a daemon is no longer reported IDLE on the re-check", async () => {
    const killed: number[] = [];
    let asked = 0;
    const status = async () => (++asked === 1 ? IDLE : "No Gradle daemons are running.");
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
    expect(killed).toEqual([]);
  });

  it("ends nothing when the re-check itself can't be read", async () => {
    const killed: number[] = [];
    let asked = 0;
    const status = async () => (++asked === 1 ? IDLE : null);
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
    expect(killed).toEqual([]);
  });

  it("stops nothing when the wrapper can't say", async () => {
    expect(await stopBuildDaemons(opts({ status: async () => null }))).toEqual([]);
  });
});

describe("reading gradle --status through the wrapper", () => {
  /** A project folder whose wrapper prints an IDLE line and exits with `exitCode`. */
  function wrapperDir(exitCode: number): string {
    const dir = mkdtempSync(join(tmpdir(), "codeden-gradle-status-"));
    if (process.platform === "win32") {
      writeFileSync(
        join(dir, "gradlew.bat"),
        `@echo off\r\necho     10 IDLE     8.5\r\nexit /b ${exitCode}\r\n`,
      );
    } else {
      const file = join(dir, "gradlew");
      writeFileSync(file, `#!/bin/sh\necho "    10 IDLE     8.5"\nexit ${exitCode}\n`);
      chmodSync(file, 0o755);
    }
    return dir;
  }

  it("resolves null when the wrapper fails, even though it printed a status", async () => {
    const dir = wrapperDir(1);
    try {
      expect(await gradleStatus(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves the output when the wrapper succeeds", async () => {
    const dir = wrapperDir(0);
    try {
      expect(await gradleStatus(dir)).toContain("10 IDLE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves null with no wrapper", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codeden-gradle-status-"));
    try {
      expect(await gradleStatus(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
