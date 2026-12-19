import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSubagentDefinitions } from "../src/services/agent-config/subagent-definitions";

function project(): string {
  return mkdtempSync(join(tmpdir(), "codeden-subagents-"));
}

function definition(root: string, name: string, text: string): void {
  const dir = join(root, ".codeden", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), text);
}

describe("subagent definition loader", () => {
  it("loads a project's definitions and reports the broken ones", () => {
    const root = project();
    definition(root, "reviewer", "---\ndescription: Reviews\nautonomy: read_only\n---\nReview it.");
    definition(root, "builder", "---\ndescription: Builds\n---\nBuild it.");
    definition(root, "renamed", "---\nname: other\ndescription: x\n---\nDo it.");
    definition(root, "bad", "---\nshell: true\n---\nDo it.");
    const found = loadSubagentDefinitions(root);
    expect(found.definitions.map((d) => d.name)).toEqual(["builder", "reviewer"]);
    expect(found.definitions[1]?.autonomy).toBe("read_only");
    const problems = found.problems.join("\n");
    expect(problems).toContain('renamed.md: name "other" must match the file name');
    expect(problems).toContain("bad.md: shell: unknown key");
  });

  it("has no definitions when the folder is missing", () => {
    expect(loadSubagentDefinitions(project())).toEqual({ definitions: [], problems: [] });
  });
});
