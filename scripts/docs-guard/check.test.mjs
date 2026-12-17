import { describe, expect, it } from "vitest";
import { checkEntries, commentLines, pathReferences } from "./check.mjs";

const lines = (text) => text.split(/\r?\n/).map((line, at) => ({ number: at + 1, text: line }));
const doc = (file, text) => ({ file, lines: lines(text) });
const exists = (reference) =>
  reference === "docs/DESIGN.md" || reference === "scripts/release/changes.mjs";

describe("docs guard", () => {
  it("finds repository paths and leaves URLs, absolute paths and placeholders alone", () => {
    expect(pathReferences("See `docs/DESIGN.md` and scripts/release/changes.mjs:12.")).toEqual([
      "docs/DESIGN.md",
      "scripts/release/changes.mjs",
    ]);
    expect(
      pathReferences("https://example.com/a/b.ts /etc/passwd ~/.codeden/x.json <dir>/x.ts *.md"),
    ).toEqual([]);
  });

  it("passes a reference to a file that exists", () => {
    const result = checkEntries([doc("docs/a.md", "Read docs/DESIGN.md first.")], { exists });
    expect(result.failures).toEqual([]);
  });

  it("fails a fixture doc that references a removed file", () => {
    const result = checkEntries(
      [doc("docs/a.md", "The classifier lives in `packages/providers/src/policy/removed.ts`.")],
      { exists },
    );
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      file: "docs/a.md",
      line: 1,
      kind: "path",
      reference: "packages/providers/src/policy/removed.ts",
    });
  });

  it("checks comment lines in source, not the code around them", () => {
    const text = [
      "// See scripts/release/removed.mjs for the old release path.",
      'const path = "scripts/release/changes.mjs";',
      "/* docs/DESIGN.md is the design. */",
    ].join("\n");
    const comments = commentLines("scripts/x.mjs", text);
    expect(comments.map((one) => one.number)).toEqual([1, 3]);
    const result = checkEntries([{ file: "scripts/x.mjs", lines: comments }], { exists });
    expect(result.failures.map((one) => one.reference)).toEqual(["scripts/release/removed.mjs"]);
    expect(commentLines("scripts/x.sh", "rm -rf x # see docs/DESIGN.md")).toEqual([
      { number: 1, text: "# see docs/DESIGN.md" },
    ]);
  });

  it("excuses a mention with an allow entry, and fails a stale one", () => {
    const allowed = [
      {
        file: "docs/a.md",
        reference: "docs/OLD.md",
        reason: "History: says where the old guide went.",
      },
    ];
    const result = checkEntries([doc("docs/a.md", "Moved from docs/OLD.md.")], { exists, allowed });
    expect(result.failures).toEqual([]);
    expect(result.staleAllows).toEqual([]);

    const stale = checkEntries([doc("docs/a.md", "Nothing stale here.")], { exists, allowed });
    expect(stale.staleAllows).toHaveLength(1);
  });

  it("fails a description of removed behaviour, unless a history mention is allowed", () => {
    const removed = [
      {
        id: "pixel-mode",
        what: "Pixel mode",
        replacedBy: "Floor",
        patterns: [/\bpixel mode\b/i],
      },
    ];
    const stale = checkEntries([doc("docs/a.md", "Pixel mode shows the crew as figures.")], {
      exists,
      removed,
    });
    expect(stale.failures[0]).toMatchObject({ kind: "removed", id: "pixel-mode" });

    const allowed = [
      {
        file: "docs/a.md",
        entry: "pixel-mode",
        pattern: "remembered pixel mode",
        reason: "History.",
      },
    ];
    const history = checkEntries(
      [doc("docs/a.md", "A browser that remembered pixel mode opens Floor.")],
      { exists, removed, allowed },
    );
    expect(history.failures).toEqual([]);
    expect(history.staleAllows).toEqual([]);
  });
});
