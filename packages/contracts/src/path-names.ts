/**
 * Paths compared the way the file system compares them: one spelling for separators, `.` and
 * `..` resolved lexically, and names folded where the platform's file system ignores case.
 *
 * This is the one comparison the protected-path checks share: the factory's merge checks
 * (configured protected paths and the vision's protected areas), the merge-fix stop-list
 * (migrations, `docs/DESIGN.md`, contract sources) and the classifier's checks of CodeDen's own
 * home and project config. Pure string work (no `node:path`), so a Windows path is read on any
 * machine and the UI can use it too.
 */

/** How a path is compared: the platform, an optional folder it is relative to, and case. */
export interface PathCompareOptions {
  /** The platform whose file system decides separators and case. Defaults to the running one. */
  platform?: string;
  /** Resolve a relative path against this folder first. Without it a path stays relative. */
  cwd?: string;
  /**
   * Fold case even where the platform's file system would not. A protected-path check sets it:
   * matching a name in another case there can only add an escalation, never let a change
   * through, and it keeps the matching POSIX had.
   */
  foldCase?: boolean;
}

/** The running platform, without depending on `process` in a browser bundle. */
function runningPlatform(): string {
  return typeof process === "undefined" ? "linux" : process.platform;
}

/** True when the platform's usual file systems compare names without regard to case. */
export function namesIgnoreCase(platform: string = runningPlatform()): boolean {
  return platform === "win32";
}

/** True when `value` names a place on its own, not one relative to a folder. */
function rooted(value: string, win: boolean): boolean {
  return win ? /^[a-z]:|^[\\/]/i.test(value) : value.startsWith("/");
}

/**
 * The canonical form of `value` for comparing: `/` separators (a `\` too on Windows, where it is
 * one; on POSIX it is an ordinary name character), `.` dropped and `..` resolved against the
 * parts before it (never above a root), no empty or trailing part, and case folded where names
 * are compared without regard to it. A relative path stays relative unless `cwd` is given.
 */
export function pathKey(value: string, options: PathCompareOptions = {}): string {
  const platform = options.platform ?? runningPlatform();
  const win = platform === "win32";
  const fold = options.foldCase ?? namesIgnoreCase(platform);
  let at = value;
  if (options.cwd && !rooted(at, win)) at = `${options.cwd}/${at}`;
  if (win) {
    at = at
      .replace(/\\/g, "/")
      .replace(/^\/\/[?.]\//, "")
      .replace(/^\/\/\?\/unc\//i, "//");
  }
  if (at === "") return "";
  const parts = at.split("/");
  const kept: string[] = [];
  let root = "";
  let i = 0;
  const first = parts[0] ?? "";
  if (win && /^[a-z]:$/i.test(first)) {
    root = first.toUpperCase();
    i = 1;
  } else if (win && first === "" && (parts[1] ?? "") === "") {
    // A UNC path: //server/share/...
    const server = parts[2];
    const share = parts[3];
    if (server) {
      root = `//${server}`;
      i = 3;
      if (share) {
        root += `/${share}`;
        i = 4;
      }
    } else {
      root = "/";
      i = 2;
    }
  } else if (first === "") {
    root = "/";
    i = 1;
  }
  for (; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (kept.length > 0 && kept[kept.length - 1] !== "..") kept.pop();
      else if (root === "") kept.push("..");
      continue;
    }
    kept.push(part);
  }
  const rest = kept.join("/");
  const joined =
    root === ""
      ? rest
      : rest === ""
        ? root
        : root.endsWith("/")
          ? `${root}${rest}`
          : `${root}/${rest}`;
  return fold ? joined.toLowerCase() : joined;
}

/** True when `a` and `b` name the same place (`pathKey`). */
export function samePath(a: string, b: string, options: PathCompareOptions = {}): boolean {
  return pathKey(a, options) === pathKey(b, options);
}

/**
 * True when `child` is `root` or lies under it, at a part boundary: `docs/DESIGN.md` is inside
 * `docs`, `docs/DESIGN.md.bak` is not inside `docs/DESIGN.md`.
 */
export function isPathInside(
  child: string,
  root: string,
  options: PathCompareOptions = {},
): boolean {
  const c = pathKey(child, options);
  const r = pathKey(root, options);
  if (r === "") return c === "";
  if (c === r) return true;
  return c.startsWith(r.endsWith("/") ? r : `${r}/`);
}
