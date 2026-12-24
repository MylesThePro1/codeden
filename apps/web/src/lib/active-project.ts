import type { Project } from "@codeden/contracts";
import { useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { useLayoutStore } from "@/stores/layout";
import { useSnapshotData } from "./queries";

/** The project on screen: the page's own, or the open session's. */
function useProjectOnScreen(): string | null {
  const { projectId, sessionId } = useParams({ strict: false }) as {
    projectId?: string;
    sessionId?: string;
  };
  const ofSession = useSnapshotData(
    (s) => (sessionId ? (s.sessions.find((x) => x.id === sessionId)?.projectId ?? null) : null),
    null,
  );
  return projectId ?? ofSession;
}

/**
 * The project new work goes to unless you pick another: the one on screen, else the one you were
 * in last, else the first. The New session view names it and lets you change it.
 */
export function useActiveProject(): Project | null {
  const onScreen = useProjectOnScreen();
  const last = useLayoutStore((s) => s.lastProjectId);
  const projects = useSnapshotData((s) => s.projects, []);
  const find = (id: string | null) => projects.find((p) => p.id === id);
  return find(onScreen) ?? find(last) ?? projects[0] ?? null;
}

/** Remember the project on screen for `useActiveProject`. Mounted once, by the app shell. */
export function useRememberProject() {
  const onScreen = useProjectOnScreen();
  const remember = useLayoutStore((s) => s.setLastProject);
  useEffect(() => {
    if (onScreen) remember(onScreen);
  }, [onScreen, remember]);
}
