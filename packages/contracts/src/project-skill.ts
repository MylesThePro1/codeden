import { z } from "zod";

/**
 * A project skill: a `SKILL.md` under `.codeden/skills/<name>/` in the checkout a session runs
 * in (or one a plugin declares). CodeDen lists them in the composer's `/` menu beside the
 * provider's own skills, and a `/<name>` message expands to the skill's text before it reaches
 * the provider, so every provider can use them without its own skill folder.
 */

/** Folder project skills live in, under a repository root. */
export const PROJECT_SKILLS_DIR = ".codeden/skills";
/** The file that makes a folder a skill. */
export const PROJECT_SKILL_FILE = "SKILL.md";
/** Most characters of a skill's file expanded into a prompt (the rest is cut). */
export const PROJECT_SKILL_MAX_CHARS = 24_000;
/** Most skills listed from one project. */
export const MAX_PROJECT_SKILLS = 100;

/** A skill's name: what follows `/` in the composer. */
export const ProjectSkillName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "use letters, digits, dots, dashes or underscores");

/** One project skill found on disk. */
export const ProjectSkill = z.object({
  name: ProjectSkillName,
  /** One line from the skill's front matter or first heading; empty when it gives none. */
  description: z.string().max(200),
  /** Absolute path of its `SKILL.md`. */
  file: z.string().min(1),
});
export type ProjectSkill = z.infer<typeof ProjectSkill>;

/**
 * The prompt a `/<skill>` message becomes: the skill's text, clearly framed as the user's
 * invocation (not as CodeDen's own instruction), then the arguments the user typed after it.
 * The text is cut to `PROJECT_SKILL_MAX_CHARS`.
 */
export function projectSkillPrompt(name: string, content: string, args = ""): string {
  const body =
    content.length > PROJECT_SKILL_MAX_CHARS ? content.slice(0, PROJECT_SKILL_MAX_CHARS) : content;
  const rest = args.trim();
  return [
    `The user invoked the project skill "${name}". Follow it for this request:`,
    "",
    body.trim(),
    ...(rest ? ["", "Arguments and request:", rest] : []),
  ].join("\n");
}
