import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRow } from "./inside";
import { killTree } from "./tree";

/** A build tool's long-lived background process, by pid. */
export interface BuildDaemon {
  pid: number;
  kind: "gradle" | "kotlin";
}

/**
 * The daemon a process runs, told by the main class on its command line: never by the
 * executable's name, since every Java program shares `java.exe` (and a name match would end
 * unrelated programs, or someone else's build).
 */
export function buildDaemonKind(row: ProcessRow): BuildDaemon["kind"] | null {
  const line = row.commandLine ?? "";
  if (/\borg\.gradle\.launcher\.daemon\.bootstrap\.GradleDaemon\b/.test(line)) return "gradle";
  if (/\borg\.jetbrains\.kotlin\.daemon\.KotlinCompileDaemon\b/.test(line)) return "kotlin";
  return null;
}

/** The build daemons among `pids` (the processes a session started), in table order. */
export function buildDaemonsIn(
  rows: readonly ProcessRow[],
  pids: ReadonlySet<number>,
): BuildDaemon[] {
  return rows.flatMap((row) => {
    if (!pids.has(row.pid)) return [];
    const kind = buildDaemonKind(row);
    return kind ? [{ pid: row.pid, kind }] : [];
  });
}

/** A Gradle daemon's state, as `gradle --status` reports it. */
export type GradleDaemonStatus = "idle" | "busy" | "stopped" | "canceled" | "unknown";

/**
 * Parse `gradle --status` output into daemon pid -> state. Its table is lines like
 * `  1234 IDLE     8.5`; anything else (headings, versions, "no daemons running") is ignored.
 */
export function parseGradleDaemonStatus(output: string): Map<number, GradleDaemonStatus> {
  const states = new Map<number, GradleDaemonStatus>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(IDLE|BUSY|STOPPED|CANCELED|UNKNOWN)\b/i.exec(line);
    if (!match) continue;
    states.set(Number(match[1]), (match[2] ?? "").toLowerCase() as GradleDaemonStatus);
  }
  return states;
}

/**
 * Which daemons a session's end may stop: its own Gradle daemons that `gradle --status` reports
 * IDLE, and none at all while any daemon is BUSY. A busy daemon may share its Kotlin daemon with
 * ours, and a build must never lose its compiler; the Kotlin daemons under a stopped Gradle
 * daemon go with its process tree. A Kotlin daemon on its own is kept: nothing tells whether a
 * client is using it.
 */
export function chooseBuildDaemons(
  daemons: readonly BuildDaemon[],
  states: ReadonlyMap<number, GradleDaemonStatus>,
): number[] {
  if ([...states.values()].some((state) => state === "busy")) return [];
  return daemons
    .filter((d) => d.kind === "gradle" && states.get(d.pid) === "idle")
    .map((d) => d.pid);
}

/**
 * `gradle --status` in `cwd`, through the project's wrapper: null when there is no wrapper or
 * it can't be read. It starts a JVM, so it is only asked when a Gradle daemon is known.
 */
export function gradleStatus(cwd: string): Promise<string | null> {
  const wrapper = process.platform === "win32" ? "gradlew.bat" : "gradlew";
  const file = join(cwd, wrapper);
  if (!existsSync(file)) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      process.platform === "win32" ? wrapper : `./${wrapper}`,
      ["--status"],
      { cwd, windowsHide: true, timeout: 30_000, shell: process.platform === "win32" },
      (_error, stdout) => resolve(stdout || null),
    );
  });
}

export interface StopBuildDaemonsOptions {
  /** The worktree the session built in: the Gradle wrapper is read there. */
  cwd: string;
  /** The process table after the session stopped. */
  rows: readonly ProcessRow[];
  /** Processes the session started (its runner descendants and what its stop cut off). */
  owned: ReadonlySet<number>;
  log?: (message: string) => void;
  /** Reads the daemon states (tests). */
  status?: (cwd: string) => Promise<string | null>;
  /** Ends a process tree (tests). */
  kill?: (pid: number) => Promise<void>;
}

/**
 * Stop the build daemons a stopped session started and left behind, after its other leftovers:
 * only its own, only idle ones, and never any while one is busy. Returns the pids it ended.
 */
export async function stopBuildDaemons(opts: StopBuildDaemonsOptions): Promise<number[]> {
  const daemons = buildDaemonsIn(opts.rows, opts.owned);
  if (!daemons.some((d) => d.kind === "gradle")) return [];
  const output = await (opts.status ?? gradleStatus)(opts.cwd).catch(() => null);
  if (output === null) return [];
  const stop = chooseBuildDaemons(daemons, parseGradleDaemonStatus(output));
  if (stop.length === 0) return [];
  const kill = opts.kill ?? ((pid: number) => killTree(pid, 2_000));
  await Promise.all(stop.map((pid) => kill(pid).catch(() => undefined)));
  opts.log?.(`stopped ${stop.length} idle build daemon(s): ${stop.join(", ")}`);
  return stop;
}
