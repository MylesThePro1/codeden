import { create } from "zustand";

/** Kept by this browser: a phone may show another project than the desk. */
const KEY = "codeden.den.project";

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** The one factory the Den shows; null: all of them. */
export const useScope = create<{ projectId: string | null }>()(() => ({ projectId: read() }));

export function showFactory(projectId: string | null): void {
  useScope.setState({ projectId });
  try {
    if (projectId) localStorage.setItem(KEY, projectId);
    else localStorage.removeItem(KEY);
  } catch {
    // It holds for as long as the page is open.
  }
}
