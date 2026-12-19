import path from "node:path";
import { agentEnv } from "./agent-env";
import { DEFAULT_PATHEXT, mergePathValues } from "./system-path";

/** The folders a POSIX shell gets when its launcher passed no PATH at all. */
const POSIX_SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/** Windows' own folders, the floor for a shell whose launcher passed no PATH. */
function windowsSystemPath(env: NodeJS.ProcessEnv): string {
  const root = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  return [
    path.win32.join(root, "System32"),
    root,
    path.win32.join(root, "System32", "Wbem"),
    // Windows PowerShell lives here, so a shell can start even from an empty PATH.
    path.win32.join(root, "System32", "WindowsPowerShell", "v1.0"),
  ].join(";");
}

/** A PATH value by any casing of its name, and the name as written. */
function findPath(env: NodeJS.ProcessEnv): [string, string | undefined] {
  const key = Object.keys(env).find((name) => name.toLowerCase() === "path");
  return [key ?? "PATH", key === undefined ? undefined : env[key]];
}

/**
 * Environment for a shell CodeDen starts for the user (§15): `agentEnv` (the user's
 * environment without CodeDen's own variables) plus `extra`, with the PATH and PATHEXT a shell
 * needs to run the user's tools.
 *
 * On Windows, PATH is merged into a single variable: `extra`'s entries first, then the
 * inherited ones, duplicates (ignoring case) dropped and order kept. Windows reads the first
 * PATH in the block, so a second copy under another name (`Path` inherited, `PATH` given) could
 * hide the real one. A missing or empty PATH falls back to Windows' own folders, and a missing
 * PATHEXT to Windows' default. On other platforms only a completely missing PATH gets the
 * system folders.
 */
export function shellEnv(
  extra: Record<string, string> = {},
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env = agentEnv(extra, base);
  if (platform !== "win32") {
    if (!env.PATH) env.PATH = POSIX_SYSTEM_PATH;
    return env;
  }
  const [inheritedKey, inherited] = findPath(base);
  const [givenKey, given] = findPath(extra);
  const merged = mergePathValues([given, inherited], platform);
  for (const name of Object.keys(env)) {
    if (name.toLowerCase() === "path") delete env[name];
  }
  const key = inherited !== undefined ? inheritedKey : given !== undefined ? givenKey : "Path";
  env[key] = merged || windowsSystemPath(env);
  const pathExt = Object.keys(env).find((name) => name.toUpperCase() === "PATHEXT");
  if (!pathExt || !env[pathExt]) {
    for (const name of Object.keys(env)) {
      if (name.toUpperCase() === "PATHEXT") delete env[name];
    }
    env.PATHEXT = DEFAULT_PATHEXT;
  }
  return env;
}
