import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ProjectSkill, SlashCommand, UserInput } from "@codeden/contracts";
import { expandSkill, listProjectSkills, readSkillText, skillsIn } from "./project-skills";

/**
 * The workflow skills CodeDen ships (`templates/workflow-skills`). Only their names and
 * descriptions reach a session's prompt; the agent reads a body from its file when it needs it.
 * They are never copied into a workspace or CodeDen's home (reading the home asks for
 * approval), and any skill or command of the same name replaces the bundled one.
 */

/** `dist/templates/…` next to a bundle (checked first), or the workspace's own folder. */
export function findWorkflowSkillsDir(here: string = import.meta.dirname): string | null {
  const candidates = [
    resolve(here, "templates/workflow-skills"),
    resolve(here, "../../../templates/workflow-skills"),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

const AGENT_DIRS = [".claude", ".agents", ".opencode", ".codex", ".pi", ".config/opencode"];

/** `cwd` and every folder above it up to the repository root. */
function upToRepo(cwd: string): string[] {
  const dirs: string[] = [];
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    dirs.push(dir);
    if (existsSync(join(dir, ".git"))) return dirs;
    if (dirname(dir) === dir) return [resolve(cwd)];
  }
}

/** Whether an agent CLI would already find a skill or command called `name` under `root`. */
function takenIn(root: string, name: string): boolean {
  return AGENT_DIRS.some((dir) =>
    [
      join("skills", name, "SKILL.md"),
      join("commands", `${name}.md`),
      join("command", `${name}.md`),
      join("prompts", `${name}.md`),
    ].some((file) => existsSync(join(root, dir, file))),
  );
}

/** The bundled skills that nothing in the project or the user's home already replaces. */
export function listWorkflowSkills(cwd: string, userHome: string): ProjectSkill[] {
  const dir = findWorkflowSkillsDir();
  if (!dir) return [];
  const project = new Set(listProjectSkills(cwd).map((s) => s.name));
  const roots = [...upToRepo(cwd), userHome];
  return skillsIn(dir).filter(
    (skill) => !project.has(skill.name) && !roots.some((root) => takenIn(root, skill.name)),
  );
}

/** The index a session starts with; the folder is named once to keep the prompt short. */
export function workflowSkillsNote(
  cwd: string,
  userHome: string,
  exclude: readonly string[] = [],
): string | null {
  const skills = listWorkflowSkills(cwd, userHome).filter((s) => !exclude.includes(s.name));
  const [first] = skills;
  if (!first) return null;
  return [
    `Workflow skills: when one applies, read ${dirname(dirname(first.file))}/<name>/SKILL.md first.`,
    ...skills.map((s) => `- ${s.name}: ${s.description}`),
  ].join("\n");
}

export function workflowSkillCommands(cwd: string, userHome: string): SlashCommand[] {
  return listWorkflowSkills(cwd, userHome).map((skill) => ({
    name: skill.name,
    description: skill.description,
    kind: "skill",
  }));
}

export function expandWorkflowSkill(cwd: string, userHome: string, input: UserInput): UserInput {
  return expandSkill(input, (name) => {
    const skill = listWorkflowSkills(cwd, userHome).find((s) => s.name === name);
    return skill ? readSkillText(skill) : null;
  });
}
