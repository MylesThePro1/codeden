import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { gitText } from "../git/exec";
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
}

async function canonical(path: string): Promise<string> {
  const real = await realpath(path).catch(() => resolve(path));
  return process.platform === "win32" ? real.toLowerCase() : real;
}

async function listWorktrees(repo: string): Promise<{ path: string; locked: boolean }[]> {
  const out = await gitText(repo, ["worktree", "list", "--porcelain"]).catch(() => "");
  const list: { path: string; locked: boolean }[] = [];
  for (const block of out.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    if (!lines[0]?.startsWith("worktree ")) continue;
    const locked = lines.some((l) => l === "locked" || l.startsWith("locked "));
    list.push({ path: lines[0].slice("worktree ".length), locked });
  }
  return list;
}

/** Classify `path` against the worktrees of `repo` (see `WorktreeState`). */
export async function worktreeState(repo: string, path: string): Promise<WorktreeInfo> {
  const target = await canonical(path);
  let registered = false;
  let locked = false;
  let containsOther = false;
  for (const wt of await listWorktrees(repo)) {
    const other = await canonical(wt.path);
    if (other === target) {
      registered = true;
      locked = wt.locked;
    } else if (isInside(target, other)) {
      containsOther = true;
    }
  }
  if (isInside(target, await canonical(repo))) containsOther = true;

  const info = { registered, locked, containsOther };
  const stat = await lstat(path).catch(() => undefined);
  if (!stat) return { state: "missing", ...info };
  if (stat.isSymbolicLink() || !stat.isDirectory()) return { state: "orphan", ...info };
  const dotGit = await lstat(resolve(path, ".git")).catch(() => undefined);
  if (!dotGit) return { state: "orphan", ...info };
  return { state: dotGit.isFile() && registered ? "registered" : "foreign", ...info };
}
