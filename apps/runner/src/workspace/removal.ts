import { resolve } from "node:path";
import type { ProjectCleanup, RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import { CommandError } from "../errors";
import { git } from "../git/exec";
import { checkExpected } from "./recovery";
import { discardFolder, isManagedWorktreePath } from "./trash";
import { forgetWorktree, repairWorktree, type WorktreeInfo } from "./worktree-state";

export { forgetWorktree } from "./worktree-state";

/** Whether a registered worktree has uncommitted changes (ignored files don't count). */
async function isDirty(path: string): Promise<boolean> {
  const status = await git(path, ["status", "--porcelain"]);
  return status.stdout.toString("utf8").trim() !== "";
}

/**
 * Decide whether `workspace.remove` may delete the path, before anything is touched (terminals
 * and processes in it are stopped only after this passes). Refuses (`not_a_worktree`) anything
 * that isn't a linked worktree of the repository, unless it is an orphan inside CodeDen's
 * worktree folder, and anything containing the repository or another worktree. A stale nested
 * registration is pruned by name (never another checkout's) and a broken link repaired first.
 * Unless forced, keeps a locked worktree (`worktree_locked`) or one with uncommitted changes
 * (`worktree_dirty`); a lock on a missing folder is dropped with its record. Ignored files
 * (build output, `node_modules`) don't count.
 */
export async function assertRemovable(
  cmd: RunnerCommandOf<"workspace.remove">,
  home: string,
  roots?: readonly string[],
  cleanup?: ProjectCleanup,
): Promise<WorktreeInfo> {
  const path = resolve(cmd.path);
  const info = await repairWorktree(cmd.repoPath, path);
  const leftAlone = (why: string) =>
    new CommandError("not_a_worktree", `${path} ${why}, so it was left alone`);
  // A folder gone since inspection holds nothing to protect; only its record is dropped. A
  // half-deleted orphan has no checkout left to compare either: its branch tip is pinned.
  if (
    cmd.expected &&
    (!isManagedWorktreePath(home, path, roots) ||
      (info.state !== "registered" && info.state !== "missing" && info.state !== "orphan"))
  )
    throw leftAlone("changed since inspection");
  if (info.containsOther)
    throw leftAlone(`contains ${info.nestedPath ?? "the repository or another worktree"}`);
  if (info.state === "foreign") throw leftAlone("is not a worktree of this repository");
  if (info.state === "orphan" && !isManagedWorktreePath(home, path, roots)) {
    throw leftAlone("is no longer a git worktree and is outside CodeDen worktree folder");
  }
  if (info.state === "missing" || info.state === "orphan") return info;
  if (info.locked) {
    // A lock on a live checkout is the owner's (a drive kept offline on purpose). Only an
    // explicit release unlocks it; a lock on a missing folder went with its record above.
    if (!cmd.force && !cmd.release)
      throw new CommandError(
        "worktree_locked",
        `${path} is locked; unlock it or remove it with Release anyway`,
      );
    await git(cmd.repoPath, ["worktree", "unlock", path]);
  }
  // The final check runs for a forced release too: the snapshot saved at inspection is
  // compared with the tree as it is now, so work written after it is never deleted unreported.
  if (cmd.expected) {
    await checkExpected(path, cmd.expected, cleanup, cmd.release === true);
    return info;
  }
  if (cmd.force) return info;
  if (await isDirty(path)) {
    throw new CommandError(
      "worktree_dirty",
      `${path} has uncommitted changes; commit them or remove it with force`,
    );
  }
  return info;
}

/**
 * `workspace.remove`: delete a session worktree and git's record of it. Idempotent: a missing
 * path, or a half-deleted orphan inside `<home>/wt`, ends removed too. The folder goes to the
 * trash or is deleted in place, never through a link (`discardFolder`), then
 * Git drops this registration. The branch stays unless `deleteBranch` names it.
 */
export async function removeWorkspace(
  cmd: RunnerCommandOf<"workspace.remove">,
  home: string,
  log?: (message: string) => void,
  roots?: readonly string[],
  cleanup?: ProjectCleanup,
): Promise<RunnerCommandResult<"workspace.remove">> {
  const path = resolve(cmd.path);
  const info = await assertRemovable(cmd, home, roots, cleanup);
  const registered = info.state === "registered";
  // Changes a release saved into its recovery point are recoverable, not discarded.
  const saved = cmd.expected?.tree !== undefined;
  const discardedChanges = registered && cmd.force === true && !saved && (await isDirty(path));
  try {
    // A lock left on a folder that is gone protects nothing: drop it before the record.
    if (info.locked && info.state === "missing")
      await git(cmd.repoPath, ["worktree", "unlock", path]).catch(() => undefined);
    if (info.state !== "missing") await discardFolder(home, path, log, roots);
  } finally {
    // Also after a failure: if an in-place delete got past `.git`, the record is stale and the
    // leftover folder is an orphan the next attempt deletes.
    await forgetWorktree(cmd.repoPath, path);
  }
  if (cmd.deleteBranch) {
    await git(cmd.repoPath, ["branch", "-D", cmd.deleteBranch]).catch(() => undefined);
  }
  return { removed: true, ...(discardedChanges ? { discardedChanges } : {}) };
}
