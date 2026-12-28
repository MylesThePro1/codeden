import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Resolved-path checks for server file APIs: the real path must stay inside its root and
 * outside any `.git` folder. A path written inside a project can still lead elsewhere through
 * a symbolic link or junction, so both the written path and the real path are checked.
 */

const caseInsensitive = process.platform === "win32" || process.platform === "darwin";

/** `part` without the dots and spaces Windows drops from its end (not `.` or `..`). */
function trimmedPart(part: string): string {
  if (part === "." || part === "..") return part;
  let end = part.length;
  while (end > 0 && (part[end - 1] === "." || part[end - 1] === " ")) end -= 1;
  return part.slice(0, end);
}

/** A short name Windows may give `.git`: `GIT~1`, or the hashed form `GI1A2B~1`. */
const GIT_SHORT_NAME = /^(?:git|gi[0-9a-f]{4})~\d+$/i;

/** True when `part` (one path segment) names a `.git` folder on some file system. */
export function isGitFolderName(part: string): boolean {
  return trimmedPart(part).toLowerCase() === ".git" || GIT_SHORT_NAME.test(part);
}

/** True when any segment of `path` (either separator) names a `.git` folder. */
export function hasGitFolderPart(path: string): boolean {
  return path.split(/[\\/]+/).some(isGitFolderName);
}

/** A path no file system can look up (over-long segments or total length). */
function usablePath(path: string): boolean {
  if (path.length > 4096) return false;
  return !path.split(/[\\/]+/).some((part) => part.length > 255);
}

/**
 * The real path of `p`: its nearest existing entry with links resolved, and the missing rest
 * appended. Null when that entry can't be resolved (a broken link or a loop), so nothing is
 * assumed about where a path that cannot be resolved leads.
 */
function realPathOrNull(p: string): string | null {
  if (!usablePath(p)) return null;
  let current = p;
  const rest: string[] = [];
  for (;;) {
    let present = true;
    try {
      lstatSync(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return null;
      present = false;
    }
    if (present) break;
    const parent = dirname(current);
    if (parent === current) return p;
    rest.unshift(current.slice(parent.length).replace(/^[\\/]+/, ""));
    current = parent;
  }
  let real: string;
  try {
    real = realpathSync.native(current);
  } catch {
    return null;
  }
  return rest.length ? resolve(real, ...rest) : real;
}

const fold = (p: string) => (caseInsensitive ? p.toLowerCase() : p);

/** `child` relative to `root`, folded where the file system is. */
const relativeFolded = (root: string, child: string) => relative(fold(root), fold(child));

/** True when `child` is `root` or inside it, folded where the file system is. */
function inside(root: string, child: string): boolean {
  const rel = relativeFolded(root, child);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/**
 * Whether `path`, as written and with symbolic links resolved (a missing file through its
 * nearest existing folder), stays inside `root` and outside any `.git` folder in it. False
 * when the path can't be resolved (a broken link on the way, or a loop).
 */
export function staysInsideOutsideGit(root: string, path: string): boolean {
  const absoluteRoot = resolve(root);
  if (!usablePath(absoluteRoot)) return false;
  const absolute = resolve(absoluteRoot, path);
  if (!inside(absoluteRoot, absolute)) return false;
  if (hasGitFolderPart(relativeFolded(absoluteRoot, absolute))) return false;
  const realRoot = realPathOrNull(absoluteRoot);
  const real = realPathOrNull(absolute);
  if (realRoot === null || real === null || !inside(realRoot, real)) return false;
  return !hasGitFolderPart(relativeFolded(realRoot, real));
}

/** True when `path` itself is a symbolic link (or a Windows junction). */
export function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
