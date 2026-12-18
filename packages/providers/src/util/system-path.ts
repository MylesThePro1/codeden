import { execFile } from "node:child_process";
import path from "node:path";

/** Registry keys that hold the user's and the machine's `Path` on Windows. */
export const PATH_REGISTRY_KEYS = {
  machine: "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
  user: "HKCU\\Environment",
} as const;

/** Reads one `Path` value from the registry; `null` when it is not set or unreadable. */
export type RegistryPathReader = (scope: keyof typeof PATH_REGISTRY_KEYS) => Promise<string | null>;

/** Windows' default `PATHEXT`, for a launcher that started a process without one. */
export const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";

export interface RefreshPathOptions {
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** The environment to update (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Defaults to `reg.exe query`. */
  readRegistry?: RegistryPathReader;
}

/** The environment's PATH variable name, kept as it is written (`Path` on Windows); "PATH" when there is none. */
export function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
}

/** Split a PATH value into entries: `;` on Windows, `:` elsewhere. Quoted and empty entries are handled. */
export function splitPathValue(
  value: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  return value
    .split(platform === "win32" ? ";" : ":")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

/**
 * Merge PATH values, in order, into one: empty entries are dropped and duplicates kept once, at
 * their first place (ignoring case and a trailing separator on Windows, as the OS does), so
 * entries that were there keep their order. `undefined` values are skipped.
 */
export function mergePathValues(
  values: readonly (string | undefined)[],
  platform: NodeJS.Platform = process.platform,
): string {
  const win = platform === "win32";
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const value of values) {
    for (const entry of splitPathValue(value ?? "", platform)) {
      const key = win ? normalizeDir(entry) : entry;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged.join(win ? ";" : ":");
}

/**
 * Pick up PATH changes made since this process started (§14), e.g. a tool installed while
 * CodeDen runs. On Windows the user's and the machine's `Path` are read from the registry,
 * variables expanded, and merged into this process's PATH: existing entries keep their order
 * first, then the registry's new ones, with duplicates dropped. Everything started afterwards
 * (checks, agents, terminals) sees them, and a process that started with no PATH at all gets
 * one. The registry's `%PATH%` is expanded the way Windows does at logon, never against this
 * process's own PATH, which would copy it into itself. `PATHEXT` is restored when missing.
 * macOS and Linux have no such store; PATH is left as it is. Never throws. Returns the folders
 * that were added.
 */
export async function refreshProcessPath(opts: RefreshPathOptions = {}): Promise<string[]> {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") return [];
  const env = opts.env ?? process.env;
  const read = opts.readRegistry ?? readRegistryPath;
  let machine: string | null = null;
  let user: string | null = null;
  try {
    [machine, user] = await Promise.all([read("machine"), read("user")]);
  } catch {
    return [];
  }
  const key = pathKey(env);
  const current = env[key] ?? "";
  const withoutPath: NodeJS.ProcessEnv = { ...env };
  for (const name of Object.keys(withoutPath)) {
    if (name.toLowerCase() === "path") delete withoutPath[name];
  }
  // At logon the machine's Path is expanded first, then the user's, where %PATH% means the
  // machine's so far. A %PATH% in the machine's own value means nothing yet: expanded empty.
  const machinePath = expandWindowsVars(machine ?? "", { ...withoutPath, Path: "" });
  const userPath = expandWindowsVars(user ?? "", { ...withoutPath, Path: machinePath });
  const merged = mergePathValues([current, machinePath, userPath], platform);
  const known = new Set(splitPathValue(current, platform).map(normalizeDir));
  const added = splitPathValue(merged, platform).filter((dir) => !known.has(normalizeDir(dir)));
  if (merged) env[key] = merged;
  const pathExt = Object.keys(env).find((name) => name.toUpperCase() === "PATHEXT");
  if (!pathExt || !env[pathExt]) env.PATHEXT = DEFAULT_PATHEXT;
  return added;
}

function normalizeDir(dir: string): string {
  return path.win32.normalize(dir).replace(/\\+$/, "").toLowerCase();
}

/** Expand `%NAME%` references (case-insensitive); unknown ones are kept as they are. */
export function expandWindowsVars(value: string, env: NodeJS.ProcessEnv): string {
  const lower = new Map(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
  return value.replace(
    /%([^%;]+)%/g,
    (whole, name: string) => lower.get(name.toLowerCase()) ?? whole,
  );
}

/** Parse `reg query <key> /v Path` output. */
export function parseRegQuery(stdout: string): string | null {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(stdout);
  return m ? (m[1] ?? "") : null;
}

const readRegistryPath: RegistryPathReader = (scope) =>
  new Promise((resolve) => {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    execFile(
      path.win32.join(systemRoot, "System32", "reg.exe"),
      ["query", PATH_REGISTRY_KEYS[scope], "/v", "Path"],
      { windowsHide: true, timeout: 5_000 },
      (error, stdout) => resolve(error ? null : parseRegQuery(String(stdout))),
    );
  });
