import type { DenProject, DenSnapshot } from "@codeden/contracts";
import type { LiveNeed } from "./needs";
import { pausedOf, waitsForPerson } from "./sayings";

/** The snapshot as if there were no factory at all: a new project has nothing to show yet. */
export const nothingOf = (snapshot: DenSnapshot): DenSnapshot => ({
  ...snapshot,
  projects: [],
  items: [],
  stopped: false,
  draining: false,
  mergedToday: 0,
});

/** The snapshot as if there were only this factory; all of it for null, or for one that is gone. */
export function inScope(snapshot: DenSnapshot, projectId: string | null): DenSnapshot {
  const project = snapshot.projects.find((p) => p.id === projectId);
  if (!project) return snapshot;
  const isToldToStop = project.killSwitch || project.loopState === "stopped";
  return {
    ...snapshot,
    projects: [project],
    items: snapshot.items.filter((i) => i.projectId === projectId),
    stopped: isToldToStop && project.stillRunning.length === 0,
    draining: project.loopState === "draining",
    mergedToday: project.mergedToday,
  };
}

/** Those of these factories that wait for the person: they ask something, or have paused. */
export function waitingIn(projects: readonly DenProject[], asks: readonly LiveNeed[]) {
  const paused = new Set(
    pausedOf(projects)
      .filter(waitsForPerson)
      .map((p) => p.id),
  );
  return projects
    .filter((p) => paused.has(p.id) || asks.some((n) => n.projectId === p.id && !n.unsure))
    .map(({ id, name }) => ({ id, name }));
}
