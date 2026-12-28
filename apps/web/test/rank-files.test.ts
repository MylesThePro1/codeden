import type { SessionFileList } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { fileMatchSpan, rankFiles } from "@/lib/api/http-client";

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

  it("ranks prefix matches first, then earlier match position, then shorter paths", () => {
    const list = listOf(["src/a.ts", "lib/src/b.ts", "src/c.ts", "z/src/d.ts"]);
    expect(rankFiles(list, "src").matches.map((m) => m.path)).toEqual([
      "src/a.ts",
      "src/c.ts",
      "z/src/d.ts",
      "lib/src/b.ts",
    ]);
  });

  it("caps the result at the limit and reports more matches", () => {
    const paths = Array.from({ length: 25 }, (_, i) => `src/file${i}.ts`);
    const rank = rankFiles(listOf(paths), "src", 20);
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

describe("fileMatchSpan", () => {
  it("spans a substring match", () => {
    expect(fileMatchSpan("apps/web/src/lib/a.ts", "src/lib")).toEqual({ start: 9, end: 16 });
  });

  it("spans a subsequence match", () => {
    expect(fileMatchSpan("a1b2c3.txt", "123")).toEqual({ start: 0, end: 6 });
  });

  it("returns null when the query matches neither", () => {
    expect(fileMatchSpan("README.md", "src")).toBeNull();
  });
});
