import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  devServerOf,
  type PackageManager,
  type ProjectDevServerResponse,
  parseProjectConfig,
  type UpdateProjectDevServerRequest,
} from "@codeden/contracts";
import { badRequest, conflict } from "../errors";
import { resolveInsideOutsideGit, staysInsideOutsideGit } from "../files/path-guard";
import { detectPackageManager } from "./detect";

/**
 * The project's dev server and setup commands (§9): read, suggested and saved from
 * `.codeden/project.json` in the project's own folder. A session freezes them when it starts,
 * so a save applies to new sessions (the app test, the factory preview and the browser's
 * dev-server list all read them).
 */

const LOCKFILES = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "package-lock.json"];

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const configFile = (dir: string) => resolveInsideOutsideGit(dir, ".codeden/project.json").target;

function readText(dir: string): string | null {
  const file = configFile(dir);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function packageScripts(dir: string): Record<string, string> {
  const file = join(dir, "package.json");
  if (!staysInsideOutsideGit(dir, file)) return {};
  try {
    const pkg = JSON.parse(readFileSync(file, "utf8")) as {
      scripts?: unknown;
    };
    const scripts = pkg.scripts;
    if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) return {};
    return Object.fromEntries(
      Object.entries(scripts).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && entry[1].trim().length > 0,
      ),
    );
  } catch {
    return {};
  }
}

/** The install command for a project's lockfile, as the factory preview picks it. */
function installCommand(dir: string, manager: PackageManager): string {
  const lock = LOCKFILES.find((name) => {
    const file = join(dir, name);
    return staysInsideOutsideGit(dir, file) && existsSync(file);
  });
  if (manager === "npm") {
    return lock === "package-lock.json" ? "npm ci" : "npm install --no-package-lock";
  }
  return `${manager} install${lock && manager !== "yarn" ? " --frozen-lockfile" : ""}`;
}

/** The dev command and prepare command a folder's scripts and lockfile suggest. */
export function devServerSuggestion(dir: string): {
  command: string | null;
  setup: string[];
} {
  const manager = detectPackageManager(dir);
  const scripts = packageScripts(dir);
  const script = ["dev", "start"].find((key) => scripts[key] !== undefined);
  return {
    command: script ? `${manager ?? "npm"} run ${script}` : null,
    setup: manager ? [installCommand(dir, manager)] : [],
  };
}

/** The current settings, what the folder suggests, and the file's problems and hash. */
export function readDevServerSettings(dir: string): ProjectDevServerResponse {
  const raw = readText(dir);
  const { config, problems } = parseProjectConfig(raw ?? "{}");
  return {
    devServer: config ? (devServerOf(config) ?? null) : null,
    setup: config?.setup ?? [],
    suggestion: devServerSuggestion(dir),
    problems,
    valid: config !== null,
    sha256: raw === null ? null : sha256(raw),
  };
}

/**
 * Merge a save into the file's existing keys (never dropping checks, appTest, provider or
 * unknown keys) and validate the result. Refuses a file changed since it was read, or one
 * that is not a JSON object: a save never repairs or overwrites a broken file silently.
 */
export function prepareDevServerSave(
  dir: string,
  request: UpdateProjectDevServerRequest,
): { content: string; expectedSha256: string | null } {
  const raw = readText(dir);
  const expectedSha256 = raw === null ? null : sha256(raw);
  if (expectedSha256 !== request.expectedSha256) {
    throw conflict(
      "The file changed since it was loaded. Reload the page and try again.",
      "project_config_changed",
    );
  }
  let value: Record<string, unknown> = {};
  if (raw !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw conflict(
        ".codeden/project.json is not valid JSON; fix it before saving the dev server",
        "project_config_invalid",
      );
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw conflict(
        ".codeden/project.json is not a JSON object; fix it before saving the dev server",
        "project_config_invalid",
      );
    }
    value = parsed as Record<string, unknown>;
  }
  const next: Record<string, unknown> = { ...value };
  if (request.devServer) next.devServer = request.devServer;
  else delete next.devServer;
  if (request.setup.length > 0) next.setup = request.setup;
  else delete next.setup;

  const content = `${JSON.stringify(next, null, 2)}\n`;
  const validated = parseProjectConfig(content);
  if (!validated.config) {
    throw badRequest(
      `The dev server settings would make .codeden/project.json invalid: ${validated.problems.join("; ")}`,
      "invalid_project_config",
    );
  }
  return { content, expectedSha256 };
}
