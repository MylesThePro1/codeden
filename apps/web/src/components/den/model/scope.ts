import { create } from "zustand";

/** Kept by this browser: a phone may show another project than the desk. */
const KEY = "codeden.den.project";
/** Kept for this tab, so a reload goes on with the project that is being set up. */
const NEW_KEY = "codeden.den.new";

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}
function write(storage: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // It holds for as long as the page is open.
  }
}
const local = () => localStorage;
const session = () => sessionStorage;

interface Scope {
  /** The one factory the Den shows; null: all of them. */
  projectId: string | null;
  /**
   * Since when a new project is being set up, in epoch milliseconds of the server's clock. Until
   * its factory is there the Den shows only that conversation. Null: nobody is starting one.
   */
  newSince: number | null;
}

export const useScope = create<Scope>()(() => ({
  projectId: read(local, KEY),
  newSince: Number(read(session, NEW_KEY)) || null,
}));

/** Shows one factory, or all of them; whatever was being set up is over with that. */
export function showFactory(projectId: string | null): void {
  useScope.setState({ projectId, newSince: null });
  write(local, KEY, projectId);
  write(session, NEW_KEY, null);
}

/** Begins with a new project, on a page of its own. The factory shown before is kept in mind. */
export function beginNewProject(now: number): void {
  useScope.setState({ newSince: now });
  write(session, NEW_KEY, String(now));
}
