import { type ProcessRow, withDescendants } from "./inside";

/** The build daemons CodeDen knows, by the main class in their command line. */
export type BuildDaemonKind = "gradle" | "kotlin";

/**
 * Markers in a daemon's command line. The executable is never enough: an agent runs many plain
 * `java` processes, and only these long-lived shared ones must be handled with care.
 */
const MARKERS: ReadonlyArray<readonly [BuildDaemonKind, readonly string[]]> = [
  ["gradle", ["org.gradle.launcher.daemon.bootstrap.GradleDaemon"]],
  ["kotlin", ["org.jetbrains.kotlin.daemon.KotlinCompileDaemon"]],
];

/**
 * The build daemon a process is, from its command line alone (null: not one). Gradle and Kotlin
 * daemons are shared by every build with the same settings, and outlive the build that started
 * them, so they are never ended like other leftovers.
 */
export function buildDaemon(row: ProcessRow): BuildDaemonKind | null {
  const line = row.commandLine;
  if (!line) return null;
  for (const [kind, markers] of MARKERS) {
    if (markers.some((marker) => line.includes(marker))) return kind;
  }
  return null;
}

/**
 * The daemons that must not be ended: those with a client connected now, and, when connections
 * can't be read (`connected` undefined), every daemon, since it may be busy.
 */
export function daemonsInUse(
  rows: readonly ProcessRow[],
  connected: ReadonlySet<number> | undefined,
): Set<number> {
  const daemons = rows.filter((r) => buildDaemon(r) !== null).map((r) => r.pid);
  if (connected === undefined) return new Set(daemons);
  return new Set(daemons.filter((pid) => connected.has(pid)));
}

/**
 * The processes a stop must leave running: the daemons in use, with everything they started, so
 * a tree kill of one of their ancestors can't reach them either. A daemon proven idle is not
 * here: it is stopped like any other process of the session that started it.
 */
export function sparedDaemons(
  rows: readonly ProcessRow[],
  connected: ReadonlySet<number> | undefined,
): Set<number> {
  const inUse = daemonsInUse(rows, connected);
  return inUse.size === 0 ? new Set() : new Set(withDescendants(inUse, rows));
}
