import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { hasGitFolderPart } from "../../harden/real-path-guard";
import { forbidden } from "../errors";

export { staysInsideOutsideGit } from "../../harden/real-path-guard";

const caseInsensitive = process.platform === "win32" || process.platform === "darwin";

/** Real path of `p`, or of its nearest existing ancestor with the rest appended. */
function realish(p: string): string {
  if (p.length > 4096 || p.split(/[\\/]+/).some((part) => part.length > 255)) {
    throw forbidden("Invalid path", "path_outside_root");
  }
  let current = p;
  const rest: string[] = [];
  for (;;) {
    let present = true;
    try {
      lstatSync(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Only a missing entry is walked past; other errors (a loop, no access, too long)
      // decide nothing, so refuse instead of walking up a folder at a time.
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw forbidden("Invalid path", "path_outside_root");
      }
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
    throw forbidden("Invalid path", "path_outside_root");
  }
  return rest.length ? resolve(real, ...rest) : real;
}

/**
 * The real path of an existing file or folder (symlinks, junctions and Windows short names
 * resolved), or `undefined` when it doesn't exist.
 */
export function realPathOf(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** True when `child` is `root` or inside it (no `..` escape, no other drive). */
export function isInside(root: string, child: string): boolean {
  const a = caseInsensitive ? root.toLowerCase() : root;
  const b = caseInsensitive ? child.toLowerCase() : child;
  const rel = relative(a, b);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** A path resolved inside its root: as requested, and as the file system really resolves it. */
export interface InsideTarget {
  /** The absolute path with `..` resolved, by its text only. */
  target: string;
  /** Its real path: links, junctions and short names resolved for every existing part. */
  real: string;
  /** The root's real path, so `real` can be compared with it. */
  realRoot: string;
}

/**
 * Resolve `requested` (relative to `root`, or absolute) and make sure it stays inside `root`,
 * following symlinks so a link inside the root cannot point outside it. Throws 403 otherwise.
 */
export function resolveInsideTarget(root: string, requested: string): InsideTarget {
  if (requested.includes("\0") || root.includes("\0")) {
    throw forbidden("Invalid path", "path_outside_root");
  }
  const absoluteRoot = resolve(root);
  const target = resolve(absoluteRoot, requested);
  if (!isInside(absoluteRoot, target)) {
    throw forbidden("Path is outside the allowed folder", "path_outside_root");
  }
  const realRoot = realish(absoluteRoot);
  const real = realish(target);
  if (!isInside(realRoot, real)) {
    throw forbidden("Path resolves outside the allowed folder", "path_outside_root");
  }
  return { target, real, realRoot };
}

/**
 * Resolve `requested` inside `root` (see `resolveInsideTarget`). Throws 403 otherwise.
 * Returns the absolute (lexical) path.
 */
export function resolveInside(root: string, requested: string): string {
  return resolveInsideTarget(root, requested).target;
}

/**
 * True when `relative` names `.git` or something inside it, at any depth. Compared without case:
 * Windows and macOS file systems do not tell `.git` from `.GIT` or `.Git`, and refusing the
 * variants everywhere is harmless.
 */
export function isGitRelative(relative: string): boolean {
  return hasGitFolderPart(relative);
}

/**
 * Resolve `requested` inside `root`, refusing `.git` by any case or Windows name as well as
 * escapes. Returns the lexical target, real path and real root.
 */
export function resolveInsideOutsideGit(root: string, requested: string): InsideTarget {
  const resolved = resolveInsideTarget(root, requested);
  const relativePath = relative(resolve(root), resolved.target).split(sep).join("/");
  const realRelativePath = relative(resolved.realRoot, resolved.real).split(sep).join("/");
  if (isGitRelative(relativePath) || isGitRelative(realRelativePath)) {
    throw forbidden("Files inside .git cannot be edited", "path_blocked");
  }
  return resolved;
}
