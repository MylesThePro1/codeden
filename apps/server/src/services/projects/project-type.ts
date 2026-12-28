import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checksOf,
  type ProjectConfigFile,
  type ProjectType,
  type ProjectTypeDetection,
  type ProjectTypeSuggestion,
  parseProjectConfig,
} from "@codeden/contracts";
import { badRequest, conflict } from "../errors";
import { resolveInsideOutsideGit, staysInsideOutsideGit } from "../files/path-guard";
import { detectPackageManager } from "./detect";
import { inspectProjectConfig } from "./project-config";

/**
 * Project-type detection and starter `.codeden/project.json` snippets (§9, #103). Detection reads
 * marker files only (no builds), names its evidence, and is a suggestion: nothing is written
 * until the owner applies a snippet, and applying never overwrites existing checks without an
 * explicit `replaceChecks`.
 *
 * Priority (multi-module ambiguity): minecraft-mod > minecraft-paper > launcher > web. A plugin
 * marker beats a bare `web`; an Electron/Tauri config beats the web scripts a launcher also has.
 */

/** Date the per-type command shapes were surveyed; templates pin shapes only. */
export const PROJECT_TYPE_TEMPLATE_SURVEY_DATE = "2026-12-16";

const LABELS: Record<ProjectType, string> = {
  "minecraft-paper": "Paper plugin",
  "minecraft-mod": "Minecraft mod",
  launcher: "Desktop launcher",
  web: "Web app",
};

const MOD_MARKERS = [
  "fabric.mod.json",
  "src/main/resources/fabric.mod.json",
  "neoforge.mods.toml",
  "src/main/resources/META-INF/neoforge.mods.toml",
];
const PAPER_MARKERS = [
  "paper-plugin.yml",
  "src/main/resources/paper-plugin.yml",
  "plugin.yml",
  "src/main/resources/plugin.yml",
];
const GRADLE_BUILDS = [
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
];
const MAVEN_BUILDS = ["pom.xml"];
const LAUNCHER_CONFIGS = [
  "electron-builder.yml",
  "electron-builder.yaml",
  "electron-builder.json",
  "electron.vite.config.ts",
  "electron.vite.config.mts",
  "tauri.conf.json",
  "src-tauri/tauri.conf.json",
];
const LAUNCHER_DEPS = ["electron", "@tauri-apps/cli", "@tauri-apps/api"];

function found(dir: string, rels: string[]): string[] {
  return rels.filter((rel) => {
    const file = join(dir, rel);
    return staysInsideOutsideGit(dir, file) && existsSync(file);
  });
}

function readJson(dir: string, rel: string): Record<string, unknown> | null {
  const file = join(dir, rel);
  if (!staysInsideOutsideGit(dir, file)) return null;
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function packageScripts(dir: string): Record<string, string> {
  const pkg = readJson(dir, "package.json");
  const scripts = pkg?.scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) return {};
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(scripts)) {
    if (typeof value === "string" && value.trim()) out[name] = value;
  }
  return out;
}

function detection(type: ProjectType, evidence: string[]): ProjectTypeDetection {
  return { type, label: LABELS[type], evidence };
}

/** The project type a folder's marker files name, or null when none match. */
export function detectProjectType(dir: string): ProjectTypeDetection | null {
  const mod = found(dir, MOD_MARKERS);
  if (mod.length > 0) return detection("minecraft-mod", mod);

  const paper = found(dir, PAPER_MARKERS);
  const build = [...found(dir, GRADLE_BUILDS), ...found(dir, MAVEN_BUILDS)];
  if (paper.length > 0 && build.length > 0) {
    return detection("minecraft-paper", [...paper, build[0] as string]);
  }

  const launcher = found(dir, LAUNCHER_CONFIGS);
  if (launcher.length > 0) return detection("launcher", launcher);
  const pkg = readJson(dir, "package.json");
  const deps = [pkg?.dependencies, pkg?.devDependencies];
  const names = new Set(deps.flatMap((d) => (d && typeof d === "object" ? Object.keys(d) : [])));
  const dep = LAUNCHER_DEPS.find((n) => names.has(n));
  if (dep) return detection("launcher", [`package.json (${dep})`]);

  const scripts = packageScripts(dir);
  if (scripts.dev || scripts.test) return detection("web", ["package.json"]);
  return null;
}

/**
 * The starter `project.json` snippet for a detected type: command shapes only (surveyed
 * `PROJECT_TYPE_TEMPLATE_SURVEY_DATE`), kept tiny. Gradle/Maven for JVM types, the project's own
 * package manager (from its lockfile) for launcher/web. Checks are plain shell commands: the
 * Minecraft smoke check (#104) needs a jar and EULA acceptance this cannot know, so a template
 * never invents one; its object shape is accepted when the owner adds it.
 */
export function starterProjectConfig(
  dir: string,
  detected: ProjectTypeDetection,
): Record<string, unknown> {
  const wrapper = existsSync(join(dir, "gradlew")) || existsSync(join(dir, "gradlew.bat"));
  const gradle = wrapper || found(dir, GRADLE_BUILDS).length > 0;
  const gradleCmd = wrapper ? "./gradlew" : "gradle";
  const gradleSetup = wrapper ? ["./gradlew --version"] : [];

  if (detected.type === "minecraft-paper") {
    return gradle
      ? {
          setup: gradleSetup,
          checks: [`${gradleCmd} compileJava`, `${gradleCmd} test`],
          maxConcurrentBuilds: 1,
        }
      : { checks: ["mvn compile", "mvn test"], maxConcurrentBuilds: 1 };
  }
  if (detected.type === "minecraft-mod") {
    return gradle
      ? {
          setup: gradleSetup,
          checks: [`${gradleCmd} test`, `${gradleCmd} check`],
          maxConcurrentBuilds: 1,
        }
      : { checks: ["mvn test", "mvn verify"], maxConcurrentBuilds: 1 };
  }

  const pm = detectPackageManager(dir) ?? "npm";
  const scripts = packageScripts(dir);
  const devServer = scripts.dev ? `${pm} run dev` : scripts.start ? `${pm} run start` : undefined;
  if (detected.type === "launcher") {
    const smoke = scripts.package
      ? `${pm} run package`
      : scripts.dist
        ? `${pm} run dist`
        : `${pm} run package # TODO: replace with your package smoke command`;
    return {
      setup: [`${pm} install`],
      ...(devServer ? { devServer } : {}),
      checks: [`${pm} run typecheck`, `${pm} test`, smoke],
    };
  }
  const checks: string[] = [];
  if (scripts.typecheck) checks.push(`${pm} run typecheck`);
  if (scripts.test) checks.push(`${pm} test`);
  if (scripts.build) checks.push(`${pm} run build`);
  return {
    setup: [`${pm} install`],
    ...(devServer ? { devServer } : {}),
    checks: checks.length > 0 ? checks : [`${pm} run typecheck`, `${pm} test`, `${pm} run build`],
  };
}

/**
 * The suggestion to offer for a project folder: a detected type with its starter snippet, only
 * when the project has no checks yet and its `.codeden/project.json` is valid or missing (a broken
 * file is reported as a problem instead; scaffolding over it would hide the mistake).
 */
export function projectTypeSuggestion(dir: string): ProjectTypeSuggestion | null {
  const { config, problems } = inspectProjectConfig(dir);
  if (problems.length > 0 || (config && checksOf(config).length > 0)) return null;
  const detected = detectProjectType(dir);
  if (!detected) return null;
  const snippet = `${JSON.stringify(starterProjectConfig(dir, detected), null, 2)}\n`;
  return { ...detected, snippet, surveyDate: PROJECT_TYPE_TEMPLATE_SURVEY_DATE };
}

/**
 * One-line warning for `codeden doctor`: a detected type with no checks configured (empty checks
 * look like passing checks, when really nothing ran). Null when there is nothing to warn about.
 */
export function projectTypeChecksWarning(dir: string): string | null {
  const detected = detectProjectType(dir);
  if (!detected) return null;
  const { config, problems } = inspectProjectConfig(dir);
  if (config && checksOf(config).length > 0) return null;
  const why =
    problems.length > 0
      ? `.codeden/project.json can't be used (${problems.join("; ")})`
      : ".codeden/project.json has no checks";
  return `Detected ${detected.label} (${detected.evidence.join(", ")}) but ${why} — add starter checks from the New session view, or checks will never run`;
}

/**
 * Write an owner-applied starter snippet into `.codeden/project.json` (§9, #103). Merge rules:
 * existing keys win (their values are kept verbatim); snippet keys fill only what is missing —
 * except `checks`, which replaces existing checks only when `replaceChecks` is set (the explicit
 * UI action) or they are identical. An existing invalid or non-object file is refused, never
 * overwritten silently. The merged file is validated with `parseProjectConfig` before anything
 * is written, and applying the same snippet twice yields the same bytes (idempotent).
 *
 * Returns the config CodeDen now uses.
 */
export function applyStarterSnippet(
  dir: string,
  rawSnippet: string,
  opts: { replaceChecks?: boolean } = {},
): ProjectConfigFile {
  const parsed = parseProjectConfig(rawSnippet);
  if (!parsed.config || parsed.problems.length > 0) {
    throw badRequest(
      `The starter snippet is not a valid .codeden/project.json: ${parsed.problems.join("; ")}`,
      "invalid_project_type_snippet",
    );
  }
  const snippet = JSON.parse(rawSnippet) as Record<string, unknown>;

  const file = resolveInsideOutsideGit(dir, ".codeden/project.json").target;
  let existing: Record<string, unknown> = {};
  if (existsSync(file)) {
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw conflict(
        ".codeden/project.json is not valid JSON; fix it before applying starter checks",
        "project_config_invalid",
      );
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw conflict(
        ".codeden/project.json is not a JSON object; fix it before applying starter checks",
        "project_config_invalid",
      );
    }
    existing = value as Record<string, unknown>;
  }

  const merged: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(snippet)) {
    if (key === "checks") {
      const current = existing.checks;
      const hasChecks = Array.isArray(current) && current.length > 0;
      const same = JSON.stringify(current ?? []) === JSON.stringify(value);
      if (hasChecks && !same && opts.replaceChecks !== true) {
        throw conflict(
          ".codeden/project.json already has checks; not overwriting them (apply with replaceChecks to replace)",
          "project_checks_exist",
        );
      }
      merged.checks = value;
    } else if (merged[key] === undefined) {
      merged[key] = value;
    }
  }

  const text = `${JSON.stringify(merged, null, 2)}\n`;
  const validated = parseProjectConfig(text);
  if (!validated.config) {
    throw badRequest(
      `Applying the snippet would make .codeden/project.json invalid: ${validated.problems.join("; ")}`,
      "invalid_project_type_snippet",
    );
  }
  mkdirSync(join(dir, ".codeden"), { recursive: true });
  writeFileSync(file, text);
  return validated.config;
}
