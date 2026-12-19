import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { delimiter, extname, join } from "node:path";

/** Base timeout for a version probe; raised on a machine other work already keeps busy. */
export const PROBE_TIMEOUT_MS = 5_000;
/** Longest a probe may take on a loaded machine. */
export const PROBE_TIMEOUT_MAX_MS = 15_000;

/**
 * A version probe's timeout, aware of machine load: `loadavg` is per core, so above one run
 * per core the probe gets up to three times as long. Windows reports no load average (always
 * 0), so there it stays the base timeout.
 */
export function probeTimeoutMs(): number {
  const [load = 0] = loadavg();
  if (load <= availableParallelism()) return PROBE_TIMEOUT_MS;
  return Math.min(PROBE_TIMEOUT_MS * 3, PROBE_TIMEOUT_MAX_MS);
}

/** The PATH entries, quoted entries unquoted, empty ones dropped, in order. */
function pathEntries(env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/, "$1").trim())
    .filter(Boolean);
}

function extensions(env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== "win32") return [""];
  const fromEnv = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  return ["", ...fromEnv.map((e) => e.toLowerCase())];
}

/**
 * The first `names` entry on PATH (with PATHEXT on Windows), or null. A bounded, read-only
 * lookup: only the PATH folders are checked, each once, no shell.
 */
export function which(names: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = pathEntries(env);
  const exts = extensions(env);
  for (const name of names) {
    const tries = extname(name) ? [name] : exts.map((ext) => `${name}${ext}`);
    for (const dir of dirs) {
      for (const file of tries) {
        const full = join(dir, file);
        try {
          if (existsSync(full) && statSync(full).isFile()) return full;
        } catch {
          // An unreadable PATH entry is skipped, not fatal.
        }
      }
    }
  }
  return null;
}

/**
 * Run one bounded, read-only command and return its first output line, or null when it fails,
 * times out or prints nothing. No shell; `windowsHide`. A `.bat`/`.cmd` on Windows is not run
 * (execFile refuses it without a shell), so its version stays unverified.
 */
export function runBounded(
  file: string,
  args: string[],
  timeoutMs: number = probeTimeoutMs(),
): Promise<string | null> {
  if (process.platform === "win32" && /\.(bat|cmd)$/i.test(file)) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error && !stdout) return resolve(null);
        const line = stdout.split(/\r?\n/).find((l) => l.trim());
        resolve(line?.trim().slice(0, 200) ?? null);
      },
    );
  });
}

/** Folders a bounded project scan never walks into: caches and build output of every engine. */
const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".codeden",
  ".godot",
  ".import",
  "node_modules",
  "Library",
  "Temp",
  "Obj",
  "Binaries",
  "Intermediate",
  "DerivedDataCache",
  "Saved",
  "build",
  "Build",
  "dist",
  "out",
  ".venv",
  "venv",
  ".gradle",
  "vendor",
  "Pods",
  "target",
]);

/** Most files a project scan keeps. */
export const SCAN_MAX_FILES = 4000;
/** Deepest folder a project scan walks. */
export const SCAN_MAX_DEPTH = 4;

/** Relative paths (forward slashes) of a project's files, bounded and read-only. */
export interface ProjectScan {
  files: string[];
  /** The walk stopped at its depth or file bound: markers may be missed. */
  truncated: boolean;
}

/**
 * List a project folder's files without following symlinks, up to `SCAN_MAX_DEPTH` and
 * `SCAN_MAX_FILES`, skipping engine caches, build output and dependency folders. Only names are
 * read here; nothing is opened, run or written.
 */
export function scanProject(root: string): ProjectScan {
  const files: string[] = [];
  let truncated = false;
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > SCAN_MAX_DEPTH) {
      truncated = true;
      return;
    }
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= SCAN_MAX_FILES) {
        truncated = true;
        return;
      }
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), childRel, depth + 1);
      } else if (entry.isFile()) {
        files.push(childRel);
      }
    }
  };
  walk(root, "", 0);
  files.sort();
  return { files, truncated };
}

/** Read at most `maxBytes` of a text file, or null when it is missing or unreadable. */
export function readTextBounded(path: string, maxBytes = 256 * 1024): string | null {
  let fd: number | undefined;
  try {
    if (!statSync(path).isFile()) return null;
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(maxBytes);
    const read = readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
