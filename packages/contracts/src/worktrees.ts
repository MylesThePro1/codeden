import path from "node:path";

/**
 * Where managed session workspaces (git worktrees) live (#172). The default is
 * `<home>/wt`; `Settings.worktrees.directory` or the `CODEDEN_WORKTREES`
 * environment variable (which wins) may point new workspaces at another folder,
 * typically a Dev Drive on Windows. Existing workspaces keep working where they
 * are, so CodeDen always knows both roots until the old one is empty.
 */
export type WorktreesSource = "env" | "setting" | "default";

/** The resolved workspaces folder, where it came from, and every managed root. */
export interface WorktreesResolution {
  /** Folder new workspaces are created in. */
  dir: string;
  /** Which of env / setting / default supplied `dir`. */
  source: WorktreesSource;
  /** Legacy root first, then the resolved one when different (deduplicated). */
  roots: string[];
}

const api = (platform: string) => (platform === "win32" ? path.win32 : path.posix);
const fold = (platform: string, value: string) =>
  platform === "win32" ? value.toLowerCase() : value;

/** The legacy workspaces folder `<home>/wt`. */
export function legacyWorktreesDir(home: string, platform: string = process.platform): string {
  return api(platform).join(api(platform).resolve(home), "wt");
}

/**
 * Resolve where new workspaces go: `env` (`CODEDEN_WORKTREES`, when given) wins
 * over the persisted `setting`, which wins over `<home>/wt`. Roots always list
 * the legacy folder first so workspaces made before the change stay managed.
 */
export function resolveWorktreesDir(opts: {
  home: string;
  setting?: string | null;
  env?: string | null;
  platform?: string;
}): WorktreesResolution {
  const platform = opts.platform ?? process.platform;
  const p = api(platform);
  const env = opts.env === undefined ? process.env.CODEDEN_WORKTREES : opts.env;
  const fromEnv = env?.trim();
  const fromSetting = opts.setting?.trim();
  const source: WorktreesSource = fromEnv ? "env" : fromSetting ? "setting" : "default";
  const picked = fromEnv || fromSetting;
  const dir = picked ? p.resolve(picked) : legacyWorktreesDir(opts.home, platform);
  const legacy = legacyWorktreesDir(opts.home, platform);
  const roots = [legacy];
  if (fold(platform, dir) !== fold(platform, legacy)) roots.push(dir);
  return { dir, source, roots };
}

/** True when `a` and `b` name the same folder (case-insensitive on Windows). */
export function sameWorktreePath(
  a: string,
  b: string,
  platform: string = process.platform,
): boolean {
  const p = api(platform);
  return fold(platform, p.resolve(a)) === fold(platform, p.resolve(b));
}

/** True when `child` is `root` or inside it (no `..` escape, no other drive). */
export function worktreePathInside(
  child: string,
  root: string,
  platform: string = process.platform,
): boolean {
  const p = api(platform);
  const rel = p.relative(fold(platform, p.resolve(root)), fold(platform, p.resolve(child)));
  return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
}

/**
 * Why a configured workspaces folder cannot be used, or null when it can. A
 * folder inside CodeDen's home other than the legacy `<home>/wt` is refused: the
 * home's own guard assumes workspaces are its `wt/` child or wholly outside it.
 */
export function configuredWorktreesProblem(
  dir: string,
  home: string,
  platform: string = process.platform,
): string | null {
  const p = api(platform);
  if (!p.isAbsolute(dir)) return `Workspaces folder must be an absolute folder: ${dir}`;
  const resolved = p.resolve(dir);
  if (p.parse(resolved).root === resolved) return "Workspaces folder must not be a filesystem root";
  if (sameWorktreePath(resolved, home, platform))
    return "Workspaces folder must not be CodeDen's own home folder";
  if (
    worktreePathInside(resolved, home, platform) &&
    !sameWorktreePath(resolved, legacyWorktreesDir(home, platform), platform)
  )
    return `Workspaces folder must not be inside CodeDen's home (${home}); leave it unset for ${legacyWorktreesDir(home, platform)} or choose a folder outside the home`;
  return null;
}

/**
 * The shallowest existing component of `dir` (or `dir` itself) that is a link,
 * or null. `isLink` is the caller's `lstat` check, so this stays pure.
 * Components that are also ancestors of `boundary` (CodeDen's home) are
 * skipped: a platform link above both (macOS `/var` → `/private/var`) is
 * consistent everywhere, while a link at or below the home, or on the way to
 * a configured folder outside it, is the dangerous kind (#172).
 */
export function firstLinkedComponent(
  dir: string,
  isLink: (prefix: string) => boolean,
  platform: string = process.platform,
  boundary?: string,
): string | null {
  const p = api(platform);
  const prefixesOf = (value: string): string[] => {
    const resolved = p.resolve(value);
    const { root } = p.parse(resolved);
    const out: string[] = [];
    let prefix = root;
    for (const part of resolved
      .slice(root.length)
      .split(/[\\/]+/)
      .filter(Boolean)) {
      prefix = prefix ? p.join(prefix, part) : part;
      out.push(prefix);
    }
    return out;
  };
  const skip = new Set(
    (boundary ? prefixesOf(boundary) : []).map((prefix) => fold(platform, prefix)),
  );
  for (const prefix of prefixesOf(dir)) {
    if (skip.has(fold(platform, prefix))) continue;
    if (isLink(prefix)) return prefix;
  }
  return null;
}

/** The refusal for a workspaces folder reached through a folder link (#172). */
export function worktreeLinkMessage(linked: string): string {
  return `Workspaces folder goes through a folder link at ${linked}. Point the workspaces setting or CODEDEN_WORKTREES at the real folder instead of linking CodeDen's wt folder: git resolves the link to another drive while CodeDen stores the linked path, so sessions would look like they work outside their workspace.`;
}
