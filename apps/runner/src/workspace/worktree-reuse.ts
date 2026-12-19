import { resolve } from "node:path";
import { sameWorktreePath } from "@codeden/contracts";
import { CommandError } from "../errors";
import { git } from "../git/exec";
import { currentBranch } from "../git/ops";
import { isManagedWorktreePath } from "./trash";
import { listWorktrees, worktreeState } from "./worktree-state";

export interface ReusedWorktree {
  cwd: string;
  branch: string | null;
  created: false;
}

/** Git's own refusal when a branch is checked out somewhere else, in either wording. */
const BRANCH_TAKEN = /is already (?:checked out|used by worktree) at/;

/** Whether a failed `git worktree add` was the branch being checked out elsewhere. */
export function branchTakenError(error: unknown): boolean {
  return error instanceof CommandError && BRANCH_TAKEN.test(error.message);
}

const reason = (text: string) => new CommandError("worktree_in_use", text);

/**
 * The worktree already holding `branch`, if a session may attach to it, or null when the
 * branch is free (a stale record was pruned). Git allows one checkout of a branch, so
 * creating a second worktree for it can only fail with git's raw error: a session that asks
 * for the branch is attached to the existing checkout instead. That worktree must be this
 * repository's, on the branch, unlocked, and not nested around another checkout; one with
 * uncommitted changes is refused (the changes may be another session's), with what to do.
 */
export async function reuseBranchWorktree(
  repo: string,
  target: string,
  branch: string,
  ctx: { home: string; roots?: readonly string[] },
): Promise<ReusedWorktree | null> {
  const entry = (await listWorktrees(repo)).find((w) => w.branch === branch);
  if (!entry) return null;
  // Git prints paths with forward slashes; the session's own path is native.
  const existing = resolve(entry.path);
  if (sameWorktreePath(existing, target)) return { cwd: target, branch, created: false };
  const info = await worktreeState(repo, existing);
  if (info.state === "missing") {
    // A stale record (its folder is gone) reserves the branch for nothing: prune it, then
    // the caller creates the worktree. Git keeps locked records, so say why it stays.
    if (info.locked)
      throw new CommandError(
        "worktree_locked",
        `The branch ${branch} is held by a stale, locked worktree record at ${existing}. Unlock it (git worktree unlock "${existing}") or choose another branch.`,
      );
    await git(repo, ["worktree", "prune", "--expire=now"]);
    return null;
  }
  if (!isManagedWorktreePath(ctx.home, existing, ctx.roots)) {
    const where = sameWorktreePath(existing, repo)
      ? `the project folder itself (${existing})`
      : `a worktree outside CodeDen's workspaces (${existing})`;
    throw reason(
      `The branch ${branch} is checked out in ${where}. Start the session in that folder (in place) or free the branch there, then start again.`,
    );
  }
  if (info.state !== "registered" || info.containsOther)
    throw reason(
      `The branch ${branch} is checked out at ${existing}, but that folder is not a usable worktree of this repository. Inspect it, then release it or choose another branch.`,
    );
  if (info.locked)
    throw new CommandError(
      "worktree_locked",
      `The branch ${branch} is checked out in a locked worktree at ${existing}. Unlock it (git worktree unlock "${existing}") or choose another branch.`,
    );
  // The list can be stale: only a checkout actually on the branch is reused.
  if ((await currentBranch(existing).catch(() => null)) !== branch) return null;
  const changes = await git(existing, ["status", "--porcelain"]);
  if (changes.stdout.length > 0)
    throw reason(
      `The branch ${branch} is already checked out in another worktree at ${existing}, and that worktree has uncommitted changes. Inspect it, wait for its session to finish, or release it (archive its session), then start this one again.`,
    );
  return { cwd: existing, branch, created: false };
}
