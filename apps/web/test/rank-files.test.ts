import type { SessionFileList } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { fileMatchRanges, rankFiles } from "@/lib/file-ranking";

const listOf = (paths: string[]): SessionFileList => ({
  root: "/wt",
  entries: paths.map((path) => ({ path, kind: "file" as const })),
  truncated: false,
});

describe("rankFiles", () => {
  it("matches substring and subsequence, case-insensitively", () => {
    const list = listOf(["src/lib/a.ts", "a1b2c3.txt", "README.md"]);
    expect(rankFiles(list, "SRC/LIB").matches.map((m) => m.path)).toEqual(["src/lib/a.ts"]);
    expect(rankFiles(list, "123").matches.map((m) => m.path)).toEqual(["a1b2c3.txt"]);
  });

  it("ranks contiguous prefixes first, then shorter paths, then earlier fuzzy matches", () => {
    const list = listOf(["sxxrc.ts", "long/src/a.ts", "x/src/very-long-file.ts", "src/a.ts"]);
    expect(rankFiles(list, "src").matches.map((m) => m.path)).toEqual([
      "src/a.ts",
      "sxxrc.ts",
      "long/src/a.ts",
      "x/src/very-long-file.ts",
    ]);
  });

  it("defaults to 20 results and reports when more matches exist", () => {
    const paths = Array.from({ length: 25 }, (_, i) => `src/file${i}.ts`);
    const rank = rankFiles(listOf(paths), "src");
    expect(rank.matches).toHaveLength(20);
    expect(rank.hasMore).toBe(true);
    expect(rankFiles(listOf(paths.slice(0, 5)), "src").hasMore).toBe(false);
  });

  it("returns no matches for an empty query", () => {
    expect(rankFiles(listOf(["a.ts"]), "")).toEqual({ matches: [], hasMore: false });
  });

  it("ignores directories", () => {
    const list: SessionFileList = {
      root: "/wt",
      entries: [
        { path: "src", kind: "dir" },
        { path: "src/a.ts", kind: "file" },
      ],
      truncated: false,
    };
    expect(rankFiles(list, "src").matches.map((m) => m.path)).toEqual(["src/a.ts"]);
  });
});

describe("fileMatchRanges", () => {
  it("returns the range of a substring match", () => {
    expect(fileMatchRanges("apps/web/src/lib/a.ts", "src/lib")).toEqual([{ start: 9, end: 16 }]);
  });

  it("returns each matched run of a subsequence", () => {
    expect(fileMatchRanges("a1b2c3.txt", "123")).toEqual([
      { start: 1, end: 2 },
      { start: 3, end: 4 },
      { start: 5, end: 6 },
    ]);
  });

  it("returns no ranges when the query matches neither", () => {
    expect(fileMatchRanges("README.md", "src")).toEqual([]);
  });
});
