import type { SessionFileList } from "@codeden/contracts";

/** A file match for the quick-open finder: path, kind and ranking details. */
export interface FileMatch {
  path: string;
  kind: "file" | "dir";
  /** The path begins with the query as a contiguous substring. */
  prefix: boolean;
  /** Index in `path` where the first matching character occurs. */
  at: number;
}

export interface FileRank {
  matches: FileMatch[];
  /** Whether the list holds more matches than the cap. */
  hasMore: boolean;
}

/** The matching character ranges in a path, including fuzzy subsequence matches. */
export function fileMatchRanges(path: string, query: string): { start: number; end: number }[] {
  const q = query.toLowerCase();
  const lower = path.toLowerCase();
  if (!q) return [];
  const at = lower.indexOf(q);
  let indices: number[];
  if (at !== -1) {
    indices = Array.from({ length: q.length }, (_, i) => at + i);
  } else {
    indices = [];
    let from = 0;
    for (const ch of q) {
      const index = lower.indexOf(ch, from);
      if (index === -1) return [];
      indices.push(index);
      from = index + 1;
    }
  }
  const ranges: { start: number; end: number }[] = [];
  for (const index of indices) {
    const last = ranges.at(-1);
    if (last && last.end === index) last.end++;
    else ranges.push({ start: index, end: index + 1 });
  }
  return ranges;
}

/**
 * Rank the file list for the quick-open finder: a file matches when the query is a
 * case-insensitive substring or subsequence of its path. Contiguous prefix matches come first,
 * then shorter paths, then earlier fuzzy match positions. The result is capped at `limit`.
 */
export function rankFiles(list: SessionFileList, query: string, limit = 20): FileRank {
  const q = query.toLowerCase();
  if (!q) return { matches: [], hasMore: false };
  const matched = list.entries
    .filter((e) => e.kind === "file")
    .flatMap((e) => {
      const ranges = fileMatchRanges(e.path, q);
      return ranges.length
        ? [
            {
              path: e.path,
              kind: e.kind,
              prefix: e.path.toLowerCase().startsWith(q),
              at: ranges[0]?.start ?? 0,
            },
          ]
        : [];
    })
    .sort(
      (a, b) => Number(b.prefix) - Number(a.prefix) || a.path.length - b.path.length || a.at - b.at,
    );
  return { matches: matched.slice(0, limit), hasMore: matched.length > limit };
}
