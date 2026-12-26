import type { DenSnapshot } from "@codeden/contracts";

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
