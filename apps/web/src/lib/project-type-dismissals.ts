import { ProjectType } from "@codeden/contracts";
import { useSyncExternalStore } from "react";

/**
 * Dismissed project-type suggestions in this browser, by project id: the type that was
 * dismissed. Kept in the browser (like the MCP notice's dismissals), never on the server: a
 * dismissal is about this owner's view of a detection, not the project.
 */
const KEY = "codeden.project-type-dismissed";
/** Projects remembered; the least recently dismissed go first. */
const MAX_PROJECTS = 200;

type Dismissals = Record<string, ProjectType>;

/** What this page dismissed, for when localStorage can't be written (private mode, quota). */
let memory: Dismissals = {};
let storageWorks = true;
let version = 0;
const listeners = new Set<() => void>();

function parse(raw: string | null): Dismissals {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Dismissals = {};
    for (const [project, type] of Object.entries(value)) {
      const parsed = ProjectType.safeParse(type);
      if (parsed.success) out[project] = parsed.data;
    }
    return out;
  } catch {
    return {};
  }
}

function load(): Dismissals {
  if (!storageWorks) return memory;
  try {
    return parse(localStorage.getItem(KEY));
  } catch {
    return memory;
  }
}

function save(next: Dismissals): void {
  memory = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    storageWorks = true;
  } catch {
    // private mode or full: remembered for this page only
    storageWorks = false;
  }
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab dismissed: show the same.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    version++;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

const getVersion = () => version;

/** Whether the owner dismissed `type` for this project in this browser. */
export function isProjectTypeDismissed(projectId: string, type: ProjectType): boolean {
  return load()[projectId] === type;
}

/** `isProjectTypeDismissed`, re-rendering when a dismissal anywhere (or in another tab) changes. */
export function useProjectTypeDismissed(projectId: string, type: ProjectType): boolean {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return isProjectTypeDismissed(projectId, type);
}

/** Remember that the owner dismissed the suggestion for this project and type. */
export function dismissProjectType(projectId: string, type: ProjectType): void {
  const saved = { ...load() };
  delete saved[projectId];
  // Re-inserted, so the project moves to the end: the most recently dismissed.
  saved[projectId] = type;
  const projects = Object.keys(saved);
  for (const old of projects.slice(0, Math.max(0, projects.length - MAX_PROJECTS))) {
    delete saved[old];
  }
  save(saved);
}
