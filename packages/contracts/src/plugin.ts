import { z } from "zod";
import { MAX_PROJECT_HOOKS, ProjectHook } from "./project-config";

/**
 * A CodeDen plugin's manifest (`.codeden/plugins/<name>/plugin.json`): what it is, where its
 * entry lives, and what it contributes. The manifest is a contract only: this fork validates
 * it and lists a plugin's skills through the project skill rail; it does not execute plugin
 * code. A marketplace (install, license, update) is a design, not a feature: see
 * `docs/competitive-gaps.md` §2.
 */

/** Folder plugins live in, under a project root. */
export const PLUGIN_DIR = ".codeden/plugins";
/** The manifest file inside each plugin's folder. */
export const PLUGIN_MANIFEST_FILE = "plugin.json";
/** Most plugins one project may declare. */
export const MAX_PROJECT_PLUGINS = 32;
/** Most tools or skills one plugin may declare. */
export const MAX_PLUGIN_ENTRIES = 50;

/** A plugin name: lowercase letters, digits, dots, dashes and underscores. */
export const PluginName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/,
    "use lowercase letters, digits, dots, dashes or underscores",
  );

/** A plugin version: a semver core with an optional pre-release or build suffix. */
export const PluginVersion = z
  .string()
  .trim()
  .max(40)
  .regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, "use a version like 1.2.3");

/** A path relative to the plugin's folder that stays inside it (no `..`, no root). */
const pluginRelative = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((path) => {
      if (path.startsWith("/") || path.startsWith("\\")) return false;
      if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return false;
      return !path.split(/[\\/]/).includes("..");
    }, `${what} must be relative and stay inside the plugin folder`);

/** One tool a plugin declares: a command, run in the session's folder, and what it does. */
export const PluginTool = z
  .object({
    name: z.string().trim().min(1).max(64),
    description: z.string().trim().min(1).max(500),
    /** Shell command the tool runs in the session's working directory. */
    command: z.string().trim().min(1).max(2000),
    /** Kill it after this many seconds (the runner's default when absent). */
    timeoutSec: z.int().min(1).max(600).optional(),
  })
  .strict();
export type PluginTool = z.infer<typeof PluginTool>;

/**
 * `plugin.json`: the manifest a loader validates before a plugin contributes anything. Strict,
 * like a check: an unknown key is an error, never silently ignored. `entry` and every `skills`
 * path must stay inside the plugin's folder.
 */
export const PluginManifest = z
  .object({
    name: PluginName,
    version: PluginVersion,
    /** The plugin's entry module or executable, relative to its folder. */
    entry: pluginRelative("entry"),
    /** Event hooks it contributes (the same shape as `.codeden/project.json` hooks). */
    hooks: z.array(ProjectHook).max(MAX_PROJECT_HOOKS).default([]),
    /** Skill folders, each holding a `SKILL.md`, relative to the plugin's folder. */
    skills: z.array(pluginRelative("skill path")).max(MAX_PLUGIN_ENTRIES).default([]),
    /** Tools it declares, as commands. */
    tools: z.array(PluginTool).max(MAX_PLUGIN_ENTRIES).default([]),
  })
  .strict();
export type PluginManifest = z.infer<typeof PluginManifest>;

/** What `parsePluginManifest` found: the manifest, or why there is none. */
export interface PluginManifestParse {
  manifest: PluginManifest | null;
  /** Each problem in a line, `path: message`. */
  problems: string[];
}

function issueText(issue: { path: PropertyKey[]; message: string }): string {
  const path = issue.path
    .map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`))
    .join("");
  return path ? `${path}: ${issue.message}` : issue.message;
}

/** Parse and validate a `plugin.json`'s text; invalid JSON or schema means no manifest. */
export function parsePluginManifest(raw: string): PluginManifestParse {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return {
      manifest: null,
      problems: [`not valid JSON: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  const parsed = PluginManifest.safeParse(value);
  if (!parsed.success) {
    return { manifest: null, problems: parsed.error.issues.map(issueText) };
  }
  const manifest = parsed.data;
  const problems: string[] = [];
  const names = new Set<string>();
  for (const [i, tool] of manifest.tools.entries()) {
    if (names.has(tool.name)) problems.push(`tools[${i}].name: duplicate tool name "${tool.name}"`);
    names.add(tool.name);
  }
  if (problems.length > 0) return { manifest: null, problems };
  return { manifest, problems: [] };
}
