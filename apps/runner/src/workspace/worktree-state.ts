import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { git, gitText } from "../git/exec";
import { isInside } from "../util/paths";

/**
 * Where a worktree path stands:
 * - `missing`: nothing is there.
 * - `registered`: a linked worktree of the repository (a `.git` file, listed by git).
 * - `orphan`: a folder without `.git`, such as what an interrupted removal leaves behind.
 * - `foreign`: something git-managed that isn't a linked worktree of this repository (the
 *   repository itself, another clone, a worktree of another repository). Never removed.
 */
export type WorktreeState = "missing" | "registered" | "orphan" | "foreign";

export interface WorktreeInfo {
  state: WorktreeState;
  /** Listed by `git worktree list` (also when its folder is gone or half-deleted). */
  registered: boolean;
  /** Locked with `git worktree lock`. */
  locked: boolean;
  /** The repository or another worktree lies inside the path. */
  containsOther: boolean;
  /** What lies inside (`containsOther`): the repository or the nested worktree's path. */
  nestedPath?: string;
}

/** One checkout from `git worktree list --porcelain` (the repository itself is listed too). */
export interface ListedWorktree {
  path: string;
  /** Checked-out branch name, null when HEAD is detached (or the entry is bare). */
  branch: string | null;
  locked: boolean;
}

/**
 * A path as Git compares it: the real path of its longest existing prefix, with the rest
 * appended. A checkout gone from under a linked home still matches the resolved path Git
 * wrote into its admin entry (#437), where a plain `realpath` of the whole path would fail and
 * fall back to the caller's spelling.
 */
async function canonical(path: string): Promise<string> {
  const resolved = resolve(path);
  const tail: string[] = [];
  let current = resolved;
  for (;;) {
    const real = await realpath(current).catch(() => null);
    if (real) {
      const full = tail.length ? join(real, ...tail.reverse()) : real;
      return process.platform === "win32" ? full.toLowerCase() : full;
    }
    const parent = dirname(current);
    if (parent === current) return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    tail.push(basename(current));
    current = parent;
  }
}

/** Whether two spellings name the same path (links and case resolved). */
async function samePath(a: string, b: string): Promise<boolean> {
  return (await canonical(a)) === (await canonical(b));
}

/**
 * Every checkout of `repo`, the repository itself first (`git worktree list` order). A repo
 * git can't list reads as none, as before.
 */
export async function listWorktrees(repo: string): Promise<ListedWorktree[]> {
  const out = await gitText(repo, ["worktree", "list", "--porcelain"]).catch(() => "");
  const list: ListedWorktree[] = [];
  for (const block of out.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    if (!lines[0]?.startsWith("worktree ")) continue;
    const branch = lines.find((l) => l.startsWith("branch "));
    list.push({
      path: lines[0].slice("worktree ".length),
      branch: branch ? branch.slice("branch ".length).replace(/^refs\/heads\//, "") : null,
      locked: lines.some((l) => l === "locked" || l.startsWith("locked ")),
    });
  }
  return list;
}

/** Classify `path` against the worktrees of `repo` (see `WorktreeState`). */
export async function worktreeState(repo: string, path: string): Promise<WorktreeInfo> {
  const target = await canonical(path);
  let registered = false;
  let locked = false;
  let nestedPath: string | undefined;
  for (const wt of await listWorktrees(repo)) {
    const other = await canonical(wt.path);
    if (other === target) {
      registered = true;
      locked = wt.locked;
    } else if (isInside(target, other)) {
      nestedPath ??= wt.path;
    }
  }
  const repoInside = isInside(target, await canonical(repo));
  if (repoInside) nestedPath ??= repo;

  const info = {
    registered,
    locked,
    containsOther: nestedPath !== undefined,
    ...(nestedPath ? { nestedPath } : {}),
  };
  const stat = await lstat(path).catch(() => undefined);
  if (!stat) return { state: "missing", ...info };
  if (stat.isSymbolicLink() || !stat.isDirectory()) return { state: "orphan", ...info };
  const dotGit = await lstat(resolve(path, ".git")).catch(() => undefined);
  if (!dotGit) return { state: "orphan", ...info };
  return { state: dotGit.isFile() && registered ? "registered" : "foreign", ...info };
}

/**
 * The admin directory Git keeps for `path`, matched by the resolved spelling Git wrote into
 * its `gitdir` file: the only record this path owns, never another worktree's.
 */
export async function adminEntryOf(repo: string, path: string): Promise<string | null> {
  const common = await gitText(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const dir = join(common, "worktrees");
  const target = await canonical(path);
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const link = await readFile(join(dir, name, "gitdir"), "utf8").catch(() => null);
    // The admin entry's gitdir file points at <worktree>/.git.
    if (!link || (await canonical(dirname(resolve(link.trim())))) !== target) continue;
    return join(dir, name);
  }
  return null;
}

/**
 * Drop the registration of a checkout that is no longer usable (its folder is gone, or what
 * is left is not a worktree), and only that one: `git worktree prune` would also drop every
 * other registration whose folder is temporarily missing (an unmounted drive), so the
 * matching admin entry is removed by name instead. A lock on a missing folder protects
 * nothing, so it goes with it; a lock on a folder that still exists is the owner's and stays.
 * The branch is never deleted.
 */
export async function forgetWorktree(repo: string, path: string): Promise<void> {
  const info = await worktreeState(repo, path);
  if (!info.registered || (info.state !== "missing" && info.state !== "orphan")) return;
  if (info.locked) {
    if (info.state !== "missing") return;
    await git(repo, ["worktree", "unlock", path]).catch(() => undefined);
  }
  const entry = await adminEntryOf(repo, path);
  if (entry) await rm(entry, { recursive: true, force: true });
}

/**
 * Verify a checkout before anything is removed: prune only this path's own stale nested
 * registration (never another worktree's, which may just be on an unmounted drive), and let
 * Git repair a linked checkout whose administrative link broke (a moved repository or
 * folder). A live nested worktree still blocks; nothing outside this path is touched.
 */
export async function repairWorktree(repo: string, path: string): Promise<WorktreeInfo> {
  let info = await worktreeState(repo, path);
  // Several stale registrations can lie inside one folder: forget each, one at a time, and
  // stop as soon as the next one is live (or is the repository itself).
  while (info.containsOther && info.nestedPath && !(await samePath(info.nestedPath, repo))) {
    const nested = info.nestedPath;
    await forgetWorktree(repo, nested);
    info = await worktreeState(repo, path);
    if (info.nestedPath === nested) break;
  }
  if (info.state === "foreign" && !info.containsOther) {
    const dotGit = await lstat(resolve(path, ".git")).catch(() => undefined);
    // Only a linked checkout (.git file): a main checkout is another repository, never ours.
    if (dotGit?.isFile()) {
      await git(repo, ["worktree", "repair", path], { timeoutMs: 120_000 }).catch(() => undefined);
      info = await worktreeState(repo, path);
    }
  }
  return info;
}
