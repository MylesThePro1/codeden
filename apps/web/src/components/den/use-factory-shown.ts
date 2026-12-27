import type { DenSnapshot } from "@codeden/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { MODE_LABEL } from "@/components/factory/meta";
import { useArrival } from "./arrival";
import { usePicked } from "./model/picked-factory";
import { beginNewProject, showFactory, useScope } from "./model/scope";

/**
 * Which factory the Den shows, or that a new project is being set up. A new factory is shown as
 * soon as it is there: whoever set it up here is waiting for it. `isHeld`: all of them, for as long
 * as the tutorial shows its own.
 */
export function useFactoryShown(snapshot: DenSnapshot | undefined, isHeld: boolean) {
  const chosen = useScope((s) => s.projectId);
  const since = useScope((s) => s.newSince);
  const { place, go } = useArrival();
  const projects = snapshot?.projects;
  const newSince = isHeld ? null : since;
  const isNew = newSince !== null;
  const before = projects?.some((p) => p.id === chosen) ? chosen : null;
  const scope = isHeld || isNew ? null : before;

  const show = (projectId: string | null) => {
    const project = projects?.find((p) => p.id === projectId);
    if (!isNew && (project?.id ?? null) === scope) return;
    const count = projects?.length ?? 0;
    if (count === 0) return showFactory(null);
    const named = project ?? (count === 1 ? projects?.[0] : undefined);
    const to = named
      ? { name: named.name, line: MODE_LABEL[named.mode] }
      : { name: "All factories", line: `${count} at once` };
    go(to, () => {
      showFactory(project?.id ?? null);
      // Its settings are the ones the cog opens on.
      if (project) usePicked.setState({ projectId: project.id, among: null });
    });
  };

  /** A page of its own for a new project. `now`: the server's clock. */
  const startNew = (now: () => number) =>
    go({ name: "New project", line: "Say what it is, and it gets set up" }, () =>
      beginNewProject(now()),
    );
  /** Back from there to the factory that was shown before, or all of them. */
  const leaveNew = () => show(before);

  const [known, setKnown] = useState<ReadonlySet<string> | null>(null);
  const arrived = useEffectEvent((projectId: string) => {
    if (!isHeld && (isNew || (projects?.length ?? 0) > 1)) show(projectId);
  });
  useEffect(() => {
    if (!projects) return;
    const added = known && projects.find((p) => !known.has(p.id));
    if (added) arrived(added.id);
    if (!known || added || known.size !== projects.length)
      setKnown(new Set(projects.map((p) => p.id)));
  }, [projects, known]);
  return { scope, newSince, show, startNew, leaveNew, place };
}
