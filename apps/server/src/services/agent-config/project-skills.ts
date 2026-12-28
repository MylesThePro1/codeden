import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_PROJECT_SKILLS,
  PROJECT_SKILL_FILE,
  PROJECT_SKILL_MAX_CHARS,
  PROJECT_SKILLS_DIR,
  type ProjectSkill,
  ProjectSkillName,
  projectSkillPrompt,
  type SlashCommand,
  type UserInput,
} from "@codeden/contracts";
import { staysInsideOutsideGit } from "../../harden/real-path-guard";
import { loadPlugins } from "../plugins/plugin-loader";

/**
 * Project skills (§12.4): the `SKILL.md` files under `.codeden/skills/<name>/` in the checkout
 * a session runs in, plus the skill folders a project's plugins declare. They are listed in
 * the composer's `/` menu beside the provider's own skills (with no provider: CodeDen reads
 * them), their index rides the session's system prompt, and `/<name>` expands to the skill's
 * text before the message reaches the provider, so every provider can use them without
 * supporting a skill folder of its own.
 */

/** Read a skill's `SKILL.md` at `dir`, if it is one. */
function skillAt(dir: string, name: string, boundary = dir): ProjectSkill | null {
  if (!ProjectSkillName.safeParse(name).success) return null;
  const file = join(dir, PROJECT_SKILL_FILE);
  if (!staysInsideOutsideGit(boundary, file) || !existsSync(file)) return null;
  let text: string;
  try {
    text = readFileSync(file, "utf8").slice(0, PROJECT_SKILL_MAX_CHARS);
  } catch {
    return null;
  }
  return { name, description: description(text), file };
}

/** One line from the front matter's `description`, else the first heading or line. */
export function description(text: string): string {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const value = /^description:\s*(.+)$/m.exec(fm?.[1] ?? "")?.[1]?.trim();
  const unquoted = value?.replace(/^["']|["']$/g, "");
  const body = fm ? text.slice(fm[0].length) : text;
  const first =
    body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const line = unquoted && unquoted !== ">" && unquoted !== "|" ? unquoted : first;
  const cleaned = line.replace(/^#+\s*/, "").trim();
  return cleaned.length > 200 ? `${cleaned.slice(0, 199).trimEnd()}…` : cleaned;
}

/** Skill folders under a skills root (`<root>/<name>/SKILL.md`), sorted by name. */
export function skillsIn(root: string, boundary = root): ProjectSkill[] {
  if (!staysInsideOutsideGit(boundary, root) || !existsSync(root)) return [];
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => skillAt(join(root, name), name, boundary) ?? []);
}

/**
 * Every project skill in `root`, native ones first, then plugin ones, one per name: a plugin
 * can add a skill but never replace `.codeden/skills`.
 */
export function listProjectSkills(root: string): ProjectSkill[] {
  const found = [
    ...skillsIn(join(root, PROJECT_SKILLS_DIR), root),
    ...loadPlugins(root).plugins.flatMap((plugin) =>
      plugin.manifest.skills.flatMap(
        (skill) =>
          skillAt(join(plugin.dir, skill), skill.split(/[\\/]/).at(-1) ?? skill, root) ?? [],
      ),
    ),
  ];
  const byName = new Map<string, ProjectSkill>();
  for (const skill of found) {
    if (!byName.has(skill.name)) byName.set(skill.name, skill);
  }
  return [...byName.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_PROJECT_SKILLS);
}

/** A skill's text, bounded (`PROJECT_SKILL_MAX_CHARS`), or null when it isn't listed. */
export function readProjectSkill(root: string, name: string): string | null {
  const skill = listProjectSkills(root).find((s) => s.name === name);
  return skill ? readSkillText(skill) : null;
}

/** A listed skill's text, bounded, or null when its file can't be read. */
export function readSkillText(skill: ProjectSkill): string | null {
  try {
    return readFileSync(skill.file, "utf8").slice(0, PROJECT_SKILL_MAX_CHARS);
  } catch {
    return null;
  }
}

/** The `/` menu entries: a skill with no provider, since CodeDen expands it itself. */
export function projectSkillCommands(root: string): SlashCommand[] {
  return listProjectSkills(root).map((skill) => ({
    name: skill.name,
    description: skill.description,
    kind: "skill",
  }));
}

/**
 * The note a session starts with: which project skills exist and where, so the agent loads
 * one by reading its file when a request matches. Null when there are none.
 */
export function projectSkillsNote(root: string): string | null {
  const skills = listProjectSkills(root);
  if (skills.length === 0) return null;
  return [
    "Project skills in this checkout. When a request matches one, read its SKILL.md before working:",
    ...skills.map(
      (skill) => `- ${skill.name}: ${skill.description || "(no description)"} (${skill.file})`,
    ),
  ].join("\n");
}

/** A leading `/name`, with whatever follows it. */
const SLASH = /^\s*\/([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s+([\s\S]*))?$/;

/**
 * Expand a message that invokes a project skill (`/name [args]`) into the skill's text. A name
 * with no project skill is left exactly as typed (the provider may know it). CodeDen's own
 * project skills win over a provider skill of the same name: the name is in `.codeden/skills`.
 */
export function expandProjectSkill(root: string, input: UserInput): UserInput {
  return expandSkill(input, (name) => readProjectSkill(root, name));
}

/** `input` with its `/name` replaced by the text `read` returns for it; unchanged on null. */
export function expandSkill(input: UserInput, read: (name: string) => string | null): UserInput {
  const match = SLASH.exec(input.text);
  const name = match?.[1];
  if (!name) return input;
  const content = read(name);
  if (content === null) return input;
  return { ...input, text: projectSkillPrompt(name, content, match?.[2] ?? "") };
}
