import { describe, expect, it } from "vitest";
import { parseSubagentDefinition } from "../src";

describe("subagent definitions", () => {
  it("reads front matter and the body as the prompt", () => {
    const { definition, problems } = parseSubagentDefinition(
      [
        "---",
        "description: Reviews a change",
        "provider: claude",
        "model: sonnet",
        "tools: [Read, Grep]",
        "autonomy: read_only",
        "worktree: copy",
        "---",
        "You review changes carefully.",
      ].join("\n"),
      "reviewer",
    );
    expect(problems).toEqual([]);
    expect(definition).toMatchObject({
      name: "reviewer",
      description: "Reviews a change",
      prompt: "You review changes carefully.",
      provider: "claude",
      model: "sonnet",
      tools: ["Read", "Grep"],
      autonomy: "read_only",
      worktree: "copy",
    });
  });

  it("takes the name from the file and the description from the first line", () => {
    const { definition } = parseSubagentDefinition("# Fix the build\n\nRun the checks.", "fixer");
    expect(definition).toMatchObject({ name: "fixer", description: "Fix the build" });
  });

  it("is strict: an unknown key, a bad value or an empty prompt is a problem", () => {
    expect(parseSubagentDefinition("---\nshell: true\n---\nDo it", "x").problems).toEqual([
      "shell: unknown key",
    ]);
    expect(parseSubagentDefinition("---\nautonomy: root\n---\nDo it", "x").problems[0]).toMatch(
      /^autonomy: /,
    );
    expect(
      parseSubagentDefinition("---\ndescription: only a label\n---\n", "x").problems[0],
    ).toMatch(/^prompt: /);
  });
});
