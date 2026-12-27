import { existsSync, readFileSync } from "node:fs";
import {
  type ProjectConfigFile,
  type ProjectConfigParse,
  parseProjectConfig,
} from "@codeden/contracts";
import { resolveInsideOutsideGit } from "../files/path-guard";

const configFile = (projectPath: string) =>
  resolveInsideOutsideGit(projectPath, ".codeden/project.json").target;

/**
 * The repository's `.codeden/project.json` (§9) read from the project root, with what is wrong
 * with it (`parseProjectConfig`): a null config and no problems when it is missing. Small and
 * read on demand (new sessions), so edits apply right away.
 */
export function inspectProjectConfig(projectPath: string): ProjectConfigParse {
  const file = configFile(projectPath);
  if (!existsSync(file)) return { config: null, problems: [] };
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    return { config: null, problems: [`can't be read: ${(error as Error).message}`] };
  }
  return parseProjectConfig(raw);
}

/** The project's `.codeden/project.json`, or null when it is missing or invalid. */
export function readProjectConfig(projectPath: string): ProjectConfigFile | null {
  return inspectProjectConfig(projectPath).config;
}

/**
 * What is wrong with a project file that can't be used but may hold `pre_tool` rules, or null.
 * Its rules can't be read, so nobody may assume there are none.
 */
export function unreadableToolRules(projectPath: string): string[] | null {
  const { config, problems } = inspectProjectConfig(projectPath);
  if (config || problems.length === 0) return null;
  try {
    const raw = readFileSync(configFile(projectPath), "utf8");
    // Loose on purpose: a misspelt event is one of the mistakes that make the file invalid.
    return /pre.{0,2}tool|"required"/i.test(raw) ? problems : null;
  } catch {
    return problems;
  }
}

/**
 * The provider new sessions in a project default to: the project's own setting, else the
 * repository's `.codeden/project.json` `defaultProvider`, else null (role default / auto).
 */
export function projectDefaultProvider(project: {
  defaultProvider: string | null;
  path: string;
}): string | null {
  return project.defaultProvider ?? readProjectConfig(project.path)?.defaultProvider ?? null;
}
