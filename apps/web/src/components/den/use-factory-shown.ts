import type { DenSnapshot } from "@codeden/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { MODE_LABEL } from "@/components/factory/meta";
import { useArrival } from "./arrival";
import { usePicked } from "./model/picked-factory";
import { showFactory, useScope } from "./model/scope";

/**
 * Which factory the Den shows. A new one is shown as soon as it is there: whoever set it up here is
 * waiting for it. `isHeld`: all of them, for as long as the tutorial shows its own.
 */
export function useFactoryShown(snapshot: DenSnapshot | undefined, isHeld: boolean) {
  const chosen = useScope((s) => s.projectId);
  const { place, go } = useArrival();
  const projects = snapshot?.projects;
  const scope = !isHeld && projects?.some((p) => p.id === chosen) ? chosen : null;

  const show = (projectId: string | null) => {
    const project = projects?.find((p) => p.id === projectId);
    if ((project?.id ?? null) === scope) return;
    const count = projects?.length ?? 0;
    const to = project
      ? { name: project.name, line: MODE_LABEL[project.mode] }
      : { name: "All factories", line: `${count} at once` };
    go(to, () => {
      showFactory(project?.id ?? null);
      // Its settings are the ones the cog opens on.
      if (project) usePicked.setState({ projectId: project.id, among: null });
    });
  };

  const [known, setKnown] = useState<ReadonlySet<string> | null>(null);
  const arrived = useEffectEvent((projectId: string) => {
    if (!isHeld && (projects?.length ?? 0) > 1) show(projectId);
  });
  useEffect(() => {
    if (!projects) return;
    const added = known && projects.find((p) => !known.has(p.id));
    if (added) arrived(added.id);
    if (!known || added || known.size !== projects.length)
      setKnown(new Set(projects.map((p) => p.id)));
  }, [projects, known]);
  return { scope, show, place };
}
