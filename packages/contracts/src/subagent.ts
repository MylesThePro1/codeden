import { z } from "zod";
import { AutonomyLevel, ProviderId } from "./common";
import { DelegateWorktree } from "./delegate";

/**
 * A user-defined subagent (`.codeden/agents/<name>.md`): what a child session it starts is
 * told, which model it runs, what it may use, and how much permission it gets. The definition
 * is a contract: this fork validates and lists them; starting one from an `@name` mention is
 * the remaining runtime gap (see `docs/competitive-gaps.md` §12).
 */

/** Folder definitions live in, under a project root. */
export const SUBAGENTS_DIR = ".codeden/agents";
/** Most definitions a project may have. */
export const MAX_PROJECT_SUBAGENTS = 100;
/** Longest prompt a definition may carry. */
export const MAX_SUBAGENT_PROMPT_CHARS = 40_000;
/** Most tools one definition may name. */
export const MAX_SUBAGENT_TOOLS = 50;

/** A subagent's name: what follows `@` when it is invoked. */
export const SubagentName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "use letters, digits, dots, dashes or underscores");

/**
 * One definition. `tools` empty means the parent's tools; `autonomy` is a cap, never a grant:
 * the effective level is the lower of it and the parent's (`delegatePresetCap`'s rule).
 */
export const SubagentDefinition = z
  .object({
    name: SubagentName,
    description: z.string().trim().min(1).max(200),
    /** The child's brief, from the file's body. */
    prompt: z.string().trim().min(1).max(MAX_SUBAGENT_PROMPT_CHARS),
    provider: ProviderId.optional(),
    model: z.string().trim().min(1).max(200).optional(),
    /** Tool names it may use; empty inherits the parent's. */
    tools: z.array(z.string().trim().min(1).max(100)).max(MAX_SUBAGENT_TOOLS).default([]),
    /** Its permission level; the effective one is the lower of this and the parent's. */
    autonomy: AutonomyLevel.optional(),
    /** `none` shares the parent's folder (default), `copy` gets its own worktree. */
    worktree: DelegateWorktree.optional(),
  })
  .strict();
export type SubagentDefinition = z.infer<typeof SubagentDefinition>;

/** What `parseSubagentDefinition` found: the definition, or why there is none. */
export interface SubagentDefinitionParse {
  definition: SubagentDefinition | null;
  problems: string[];
}

/** Front matter keys this parser understands (anything else is reported). */
const KEYS = new Set(["name", "description", "provider", "model", "tools", "autonomy", "worktree"]);

function unquote(value: string): string {
  return value.replace(/^["']|["']$/g, "");
}

/** `[a, b]`, `a, b` or `a` as a list. */
function list(value: string): string[] {
  const inner = value.trim().replace(/^\[|\]$/g, "");
  return inner
    .split(",")
    .map((entry) => unquote(entry.trim()))
    .filter(Boolean);
}

/**
 * Parse a `.codeden/agents/<name>.md`: YAML-ish front matter (scalars and a `tools` list) and
 * the prompt as the body. `fallbackName` is the file's name, used when the front matter has no
 * `name`. Strict: an unknown key or a wrong value is a problem, not silently dropped.
 */
export function parseSubagentDefinition(
  raw: string,
  fallbackName: string,
): SubagentDefinitionParse {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  const body = (fm ? raw.slice(fm[0].length) : raw).trim();
  const fields: Record<string, string> = {};
  const problems: string[] = [];
  for (const line of (fm?.[1] ?? "").split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    const key = match?.[1];
    if (!match || !key) {
      problems.push(`front matter: can't read "${line.trim()}"`);
      continue;
    }
    if (!KEYS.has(key)) {
      problems.push(`${key}: unknown key`);
      continue;
    }
    fields[key] = unquote((match[2] ?? "").trim());
  }
  const value = {
    name: fields.name || fallbackName,
    description:
      fields.description || (body.split(/\r?\n/, 1)[0] ?? "").replace(/^#+\s*/, "").slice(0, 200),
    prompt: body,
    ...(fields.provider ? { provider: fields.provider } : {}),
    ...(fields.model ? { model: fields.model } : {}),
    ...(fields.tools !== undefined ? { tools: list(fields.tools) } : {}),
    ...(fields.autonomy ? { autonomy: fields.autonomy } : {}),
    ...(fields.worktree ? { worktree: fields.worktree } : {}),
  };
  const parsed = SubagentDefinition.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.join(".");
      problems.push(`${path || "definition"}: ${issue.message}`);
    }
    return { definition: null, problems };
  }
  if (problems.length > 0) return { definition: null, problems };
  return { definition: parsed.data, problems: [] };
}
