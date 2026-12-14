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
 * Which Gradle daemons a session's end may stop: its own that `gradle --status` reports IDLE,
 * and none at all while any daemon is BUSY. A busy daemon may share its Kotlin daemon with
 * ours, and a build must never lose its compiler. Kotlin daemons are not chosen here (the
 * status says nothing about them); `stopBuildDaemons` ends the session's own alongside a
 * stopped Gradle daemon, and keeps a standalone one, since nothing tells whether a client
 * is using it.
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
 * it can't be read, including when the wrapper exits with an error — its partial output is
 * not a readable status, and only a complete one may decide a kill. It starts a JVM, so it
 * is only asked when a Gradle daemon is known.
 */
export function gradleStatus(cwd: string): Promise<string | null> {
  const wrapper = process.platform === "win32" ? "gradlew.bat" : "gradlew";
  const file = join(cwd, wrapper);
  if (!existsSync(file)) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      // Relative, so a worktree path with spaces stays one shell word: cmd doesn't search
      // the working directory for a bare `gradlew.bat`, and POSIX needs the `./` anyway.
      process.platform === "win32" ? `.\\${wrapper}` : `./${wrapper}`,
      ["--status"],
      { cwd, windowsHide: true, timeout: 30_000, shell: process.platform === "win32" },
      (error, stdout) => resolve(error ? null : stdout || null),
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
 * only its own, only idle ones, and never any while one is busy. The status is read twice, the
 * second time immediately before the kill, and only pids still IDLE then are ended: a daemon
 * can start a build between the first read and the kill. The session's own Kotlin daemons go
 * alongside a stopped Gradle daemon, ended by pid rather than only through its tree, since a
 * Kotlin daemon that detached or was adopted is no longer in that tree at kill time; a Kotlin
 * daemon alone (no Gradle daemon of the session's stopped) is kept. Returns the pids ended.
 */
export async function stopBuildDaemons(opts: StopBuildDaemonsOptions): Promise<number[]> {
  const daemons = buildDaemonsIn(opts.rows, opts.owned);
  if (!daemons.some((d) => d.kind === "gradle")) return [];
  const readStates = async (): Promise<Map<number, GradleDaemonStatus> | null> => {
    const output = await (opts.status ?? gradleStatus)(opts.cwd).catch(() => null);
    return typeof output !== "string" ? null : parseGradleDaemonStatus(output);
  };
  const first = await readStates();
  if (first === null) return [];
  const candidates = chooseBuildDaemons(daemons, first);
  if (candidates.length === 0) return [];
  const confirmed = await readStates();
  if (confirmed === null) return [];
  const stillIdle = chooseBuildDaemons(daemons, confirmed);
  const stop = candidates.filter((pid) => stillIdle.includes(pid));
  if (stop.length === 0) return [];
  const kotlin = daemons.filter((d) => d.kind === "kotlin").map((d) => d.pid);
  const ended = [...stop, ...kotlin];
  const kill = opts.kill ?? ((pid: number) => killTree(pid, 2_000));
  await Promise.all(ended.map((pid) => kill(pid).catch(() => undefined)));
  opts.log?.(`stopped ${ended.length} build daemon(s): ${ended.join(", ")}`);
  return ended;
}
