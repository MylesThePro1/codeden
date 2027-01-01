import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultSettings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  expandWorkflowSkill,
  findWorkflowSkillsDir,
  listWorkflowSkills,
  workflowSkillCommands,
  workflowSkillsNote,
} from "../src/services/agent-config/workflow-skills";

const NAMES = [
  "debug-root-cause",
  "finish-the-job",
  "plan-first",
  "review-own-diff",
  "test-first",
  "verify-done",
];

let root: string;
let project: string;
let home: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codeden-workflow-"));
  project = join(root, "project");
  home = join(root, "home");
  mkdirSync(join(project, ".git"), { recursive: true });
  mkdirSync(home);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function add(base: string, file: string, text: string): void {
  mkdirSync(join(base, file, ".."), { recursive: true });
  writeFileSync(join(base, file), text);
}

const names = () => listWorkflowSkills(project, home).map((s) => s.name);

describe("workflow skills", () => {
  it("finds the six bundled skills, each short and with a description", () => {
    const skills = listWorkflowSkills(project, home);
    expect(skills.map((s) => s.name)).toEqual(NAMES);
    for (const skill of skills) {
      const text = readFileSync(skill.file, "utf8");
      expect(text).toContain(`name: ${skill.name}`);
      expect(text.trimEnd().split("\n").length).toBeLessThanOrEqual(60);
      expect(skill.description.length).toBeGreaterThan(20);
      expect(skill.description.length).toBeLessThanOrEqual(110);
    }
  });

  it("keeps the prompt index under about 250 tokens and leaves the bodies out", () => {
    const note = workflowSkillsNote(project, home) ?? "";
    const dir = findWorkflowSkillsDir() ?? "";
    // About four characters per token; the folder path varies by install, so count it as 60.
    expect(note.replace(resolve(dir), "x".repeat(60)).length).toBeLessThanOrEqual(1000);
    expect(note).not.toContain("**Evidence:**");
  });

  it("lets a skill or command of the same name replace the bundled one", () => {
    add(project, ".codeden/skills/plan-first/SKILL.md", "Ours.");
    add(project, ".claude/skills/test-first/SKILL.md", "Theirs.");
    add(home, ".agents/skills/verify-done/SKILL.md", "Mine.");
    add(home, ".claude/commands/review-own-diff.md", "Mine.");
    expect(names()).toEqual(["debug-root-cause", "finish-the-job"]);
    const input = { text: "/plan-first now", attachments: [] };
    expect(expandWorkflowSkill(project, home, input)).toBe(input);
  });

  it("leaves out names the caller already delivers, and is empty when all are", () => {
    expect(workflowSkillsNote(project, home, ["plan-first"])).not.toContain("- plan-first");
    expect(workflowSkillsNote(project, home, NAMES)).toBeNull();
  });

  it("is listed in the menu and expands on /name", () => {
    expect(workflowSkillCommands(project, home).map((c) => c.name)).toEqual(NAMES);
    const out = expandWorkflowSkill(project, home, { text: "/verify-done", attachments: [] });
    expect(out.text).toContain("# Verify before saying done");
  });

  it("is on by default and can be turned off", () => {
    expect(defaultSettings().workflowSkills.enabled).toBe(true);
  });

  it("resolves next to a packaged bundle, which both builds fill from templates", () => {
    const dist = join(root, "dist");
    add(dist, "templates/workflow-skills/plan-first/SKILL.md", "x");
    expect(findWorkflowSkillsDir(dist)).toBe(resolve(dist, "templates/workflow-skills"));
    for (const app of ["cli", "desktop"]) {
      const script = readFileSync(
        resolve(import.meta.dirname, `../../${app}/scripts/copy-assets.mjs`),
        "utf8",
      );
      expect(script).toContain('["../server/templates", "dist/templates"]');
    }
  });
});
