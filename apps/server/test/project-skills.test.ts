import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  expandProjectSkill,
  listProjectSkills,
  projectSkillCommands,
  projectSkillsNote,
  readProjectSkill,
} from "../src/services/agent-config/project-skills";

function project(): string {
  return mkdtempSync(join(tmpdir(), "codeden-skills-"));
}

function skill(root: string, base: string, name: string, text: string): void {
  const dir = join(root, base, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), text);
}

describe("project skills", () => {
  it("lists .codeden/skills with the description from front matter or the first line", () => {
    const root = project();
    skill(root, ".codeden/skills", "review", "---\ndescription: Review a change\n---\nBody");
    skill(root, ".codeden/skills", "deploy", "# Deploy the app\n\nSteps");
    const skills = listProjectSkills(root);
    expect(skills.map((s) => [s.name, s.description])).toEqual([
      ["deploy", "Deploy the app"],
      ["review", "Review a change"],
    ]);
    expect(projectSkillCommands(root)).toEqual([
      { name: "deploy", description: "Deploy the app", kind: "skill" },
      { name: "review", description: "Review a change", kind: "skill" },
    ]);
  });

  it("includes plugin skills, letting a native skill of the same name win", () => {
    const root = project();
    skill(root, ".codeden/skills", "review", "native review");
    const dir = join(root, ".codeden", "plugins", "helper");
    mkdirSync(join(dir, "skills", "review"), { recursive: true });
    mkdirSync(join(dir, "skills", "extra"), { recursive: true });
    writeFileSync(join(dir, "skills", "review", "SKILL.md"), "plugin review");
    writeFileSync(join(dir, "skills", "extra", "SKILL.md"), "extra");
    writeFileSync(
      join(dir, "plugin.json"),
      JSON.stringify({
        name: "helper",
        version: "1.0.0",
        entry: "index.js",
        skills: ["skills/review", "skills/extra"],
      }),
    );
    writeFileSync(join(dir, "index.js"), "");
    const skills = listProjectSkills(root);
    expect(skills.map((s) => s.name)).toEqual(["extra", "review"]);
    expect(readProjectSkill(root, "review")).toBe("native review");
  });

  it("expands /name into the skill text with the user's arguments", () => {
    const root = project();
    skill(root, ".codeden/skills", "review", "Review carefully.");
    const expanded = expandProjectSkill(root, {
      text: "/review the parser",
      attachments: [],
    });
    expect(expanded.text).toContain('The user invoked the project skill "review"');
    expect(expanded.text).toContain("Review carefully.");
    expect(expanded.text).toContain("the parser");
    // A name with no project skill, and text that is not a slash message, are untouched.
    expect(expandProjectSkill(root, { text: "/other x", attachments: [] }).text).toBe("/other x");
    expect(expandProjectSkill(root, { text: "please /review", attachments: [] }).text).toBe(
      "please /review",
    );
    // Attachments and the rest of the input survive the expansion.
    const kept = expandProjectSkill(root, {
      text: "/review",
      attachments: [{ kind: "file", path: "/tmp/x" } as never],
      from: "user",
    });
    expect(kept.attachments).toHaveLength(1);
    expect(kept.from).toBe("user");
  });

  it("gives the session an index of the skills it can load", () => {
    const root = project();
    expect(projectSkillsNote(root)).toBeNull();
    skill(root, ".codeden/skills", "review", "---\ndescription: Review a change\n---\n");
    const note = projectSkillsNote(root);
    expect(note).toContain("Project skills in this checkout");
    expect(note).toContain("- review: Review a change (");
    expect(note).toContain("SKILL.md)");
  });
});
