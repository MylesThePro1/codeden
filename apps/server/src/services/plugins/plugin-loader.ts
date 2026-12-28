import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  MAX_PROJECT_PLUGINS,
  PLUGIN_DIR,
  PLUGIN_MANIFEST_FILE,
  type PluginManifest,
  PROJECT_SKILL_FILE,
  parsePluginManifest,
} from "@codeden/contracts";
import { staysInsideOutsideGit } from "../../harden/real-path-guard";

/** A validated plugin found in a project. */
export interface LoadedPlugin {
  /** Its folder's name under `.codeden/plugins`. */
  folder: string;
  /** Absolute path of its folder. */
  dir: string;
  manifest: PluginManifest;
}

/** What a project's plugin folder holds, and what is wrong with the entries that don't load. */
export interface PluginDiscovery {
  plugins: LoadedPlugin[];
  /** Each problem in a line, `<plugin>/<file>: message`. */
  problems: string[];
}

/** True when `path`, resolved against `root`, stays inside it. */
function inside(root: string, path: string): boolean {
  const full = resolve(root, path);
  return full === root || full.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Load `.codeden/plugins/<name>/plugin.json` from a project folder: validate each manifest
 * (`parsePluginManifest`) and what it points at (entry exists, skills hold a `SKILL.md`, every
 * path stays inside its plugin), keeping the good ones and reporting the rest. A missing folder
 * is simply no plugins. Nothing here executes plugin code.
 */
export function loadPlugins(projectDir: string): PluginDiscovery {
  const root = join(projectDir, PLUGIN_DIR);
  if (!staysInsideOutsideGit(projectDir, root) || !existsSync(root)) {
    return { plugins: [], problems: [] };
  }
  const problems: string[] = [];
  const folders = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (folders.length > MAX_PROJECT_PLUGINS) {
    problems.push(
      `${PLUGIN_DIR}: ${folders.length} plugins, only the first ${MAX_PROJECT_PLUGINS} load`,
    );
  }
  const plugins: LoadedPlugin[] = [];
  const names = new Set<string>();
  for (const folder of folders.slice(0, MAX_PROJECT_PLUGINS)) {
    const dir = join(root, folder);
    const file = join(dir, PLUGIN_MANIFEST_FILE);
    if (!staysInsideOutsideGit(projectDir, file)) {
      problems.push(`${folder}: ${PLUGIN_MANIFEST_FILE} is outside the project`);
      continue;
    }
    if (!existsSync(file)) {
      problems.push(`${folder}: no ${PLUGIN_MANIFEST_FILE}`);
      continue;
    }
    const parsed = parsePluginManifest(readFileSync(file, "utf8"));
    if (!parsed.manifest) {
      problems.push(...parsed.problems.map((p) => `${folder}/${PLUGIN_MANIFEST_FILE}: ${p}`));
      continue;
    }
    const manifest = parsed.manifest;
    let bad = false;
    if (manifest.name !== folder) {
      problems.push(`${folder}: manifest name "${manifest.name}" must match its folder`);
      bad = true;
    }
    if (names.has(manifest.name)) {
      problems.push(`${folder}: another plugin is already named "${manifest.name}"`);
      bad = true;
    }
    if (
      !inside(dir, manifest.entry) ||
      !staysInsideOutsideGit(projectDir, join(dir, manifest.entry)) ||
      !existsSync(join(dir, manifest.entry))
    ) {
      problems.push(`${folder}: entry "${manifest.entry}" is missing or outside the plugin`);
      bad = true;
    }
    for (const skill of manifest.skills) {
      const skillFile = join(dir, skill, PROJECT_SKILL_FILE);
      if (
        !inside(dir, skill) ||
        !staysInsideOutsideGit(projectDir, skillFile) ||
        !existsSync(skillFile)
      ) {
        problems.push(
          `${folder}: skill "${skill}" is missing ${PROJECT_SKILL_FILE} or outside the plugin`,
        );
        bad = true;
      }
    }
    if (bad) continue;
    names.add(manifest.name);
    plugins.push({ folder, dir, manifest });
  }
  return { plugins, problems };
}
