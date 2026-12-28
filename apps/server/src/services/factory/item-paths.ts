import type { FactoryItem } from "@codeden/contracts";

const URL = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
/** Path-like words: `apps/web/src/`, `docs/DESIGN.md`, `factory/loop.ts`, `README.md`. */
const PATH = /[\w.@-]+(?:\/[\w.@-]+)*\/?/g;
const FILE_NAME = /^[\w@-][\w.@-]*\.[a-z][a-z0-9]{0,7}$/i;

/** Paths named in text: directories/files with at least two segments, and file names. */
export function namedPaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.replace(URL, " ").matchAll(PATH)) {
    const path = match[0]
      .replace(/^(\.{1,2}\/)+/, "")
      .replace(/\.+$/, "")
      .replace(/\/+$/, "");
    if (path.split("/").filter(Boolean).length >= 2 || FILE_NAME.test(path)) found.add(path);
  }
  return [...found];
}

/** Paths a work item is likely to touch, inferred from its issue text. */
export function itemPaths(item: Pick<FactoryItem, "title" | "summary" | "acceptanceCriteria">) {
  return namedPaths([item.title, item.summary, ...item.acceptanceCriteria].join("\n"));
}
