import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  MAX_PROJECT_SUBAGENTS,
  parseSubagentDefinition,
  SUBAGENTS_DIR,
  type SubagentDefinition,
} from "@codeden/contracts";

/** What a project's `.codeden/agents` holds, and what is wrong with the files that don't load. */
export interface SubagentDefinitionDiscovery {
  definitions: SubagentDefinition[];
  /** Each problem in a line, `<file>: message`. */
  problems: string[];
}

/**
 * Load `.codeden/agents/<name>.md` from a project folder (the session's checkout): parse each
 * definition (strict front matter, the body as its prompt), keep the good ones, and report the
 * rest. A missing folder is no definitions. Duplicate names keep the first file, sorted by name.
 */
export function loadSubagentDefinitions(projectDir: string): SubagentDefinitionDiscovery {
  const root = join(projectDir, SUBAGENTS_DIR);
  if (!existsSync(root)) return { definitions: [], problems: [] };
  const problems: string[] = [];
  const files = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
  if (files.length > MAX_PROJECT_SUBAGENTS) {
    problems.push(
      `${SUBAGENTS_DIR}: ${files.length} definitions, only the first ${MAX_PROJECT_SUBAGENTS} load`,
    );
  }
  const definitions: SubagentDefinition[] = [];
  const names = new Set<string>();
  for (const file of files.slice(0, MAX_PROJECT_SUBAGENTS)) {
    const fallbackName = basename(file, ".md");
    let raw: string;
    try {
      raw = readFileSync(join(root, file), "utf8");
    } catch (error) {
      problems.push(`${file}: can't be read: ${(error as Error).message}`);
      continue;
    }
    const parsed = parseSubagentDefinition(raw, fallbackName);
    if (!parsed.definition) {
      problems.push(...parsed.problems.map((p) => `${file}: ${p}`));
      continue;
    }
    if (parsed.definition.name !== fallbackName) {
      problems.push(`${file}: name "${parsed.definition.name}" must match the file name`);
      continue;
    }
    if (names.has(parsed.definition.name)) {
      problems.push(`${file}: another definition is already named "${parsed.definition.name}"`);
      continue;
    }
    names.add(parsed.definition.name);
    definitions.push(parsed.definition);
  }
  return { definitions, problems };
}
