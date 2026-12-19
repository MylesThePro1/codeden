import type { AppTestRun } from "@codeden/contracts";

/**
 * The recorded app test to show in the browser panel: the newest run, unless the user
 * dismissed it. Dismissing at a run's start time hides it and every older run, so an old
 * result strip never comes back after a fresh run is dismissed.
 */
export function latestAppTestRun(
  recorded: readonly AppTestRun[],
  dismissedAt: string | null,
): AppTestRun | undefined {
  return recorded.find((run) => dismissedAt === null || run.startedAt > dismissedAt);
}
