import { readdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { ProjectCleanup, RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import { CommandError } from "../errors";
import { git, gitText } from "../git/exec";
import { checkExpected } from "./recovery";
import { discardFolder, isManagedWorktreePath } from "./trash";
import { type WorktreeInfo, worktreeState } from "./worktree-state";

/** Whether a registered worktree has uncommitted changes (ignored files don't count). */
async function isDirty(path: string): Promise<boolean> {
  const status = await git(path, ["status", "--porcelain"]);
  return status.stdout.toString("utf8").trim() !== "";
}

/**
 * Decide whether `workspace.remove` may delete the path, before anything is touched (terminals
 * and processes in it are stopped only after this passes). Refuses (`not_a_worktree`) anything
 * that isn't a linked worktree of the repository, unless it is an orphan inside CodeDen's
 * worktree folder, and anything containing the repository or another worktree. Unless forced,
 * keeps a locked worktree (`worktree_locked`) or one with uncommitted changes
 * (`worktree_dirty`); ignored files (build output, `node_modules`) don't count.
 */
export async function assertRemovable(
  cmd: RunnerCommandOf<"workspace.remove">,
  home: string,
  roots?: readonly string[],
  cleanup?: ProjectCleanup,
): Promise<WorktreeInfo> {
  const path = resolve(cmd.path);
  let info = await worktreeState(cmd.repoPath, path);
  const leftAlone = (why: string) =>
    new CommandError("not_a_worktree", `${path} ${why}, so it was left alone`);
  // A folder gone since inspection holds nothing to protect; only its record is dropped.
  if (
    cmd.expected &&
    (!isManagedWorktreePath(home, path, roots) ||
      (info.state !== "registered" && info.state !== "missing"))
  )
    throw leftAlone("changed since inspection");
  if (info.state === "missing") return info;
  if (info.containsOther) {
    // A registration whose folder is gone is stale, not a live worktree inside this one:
    // prune drops it and the folder can go. A real one still blocks.
    await git(cmd.repoPath, ["worktree", "prune"]).catch(() => undefined);
    info = await worktreeState(cmd.repoPath, path);
    if (info.containsOther)
      throw leftAlone(`contains ${info.nestedPath ?? "the repository or another worktree"}`);
  }
  if (info.state === "foreign") throw leftAlone("is not a worktree of this repository");
  if (info.state === "orphan" && !isManagedWorktreePath(home, path, roots)) {
    throw leftAlone("is no longer a git worktree and is outside CodeDen worktree folder");
  }
  if (info.state !== "registered" || cmd.force) return info;
  if (info.locked) {
    // A lock left behind by an interrupted operation must not keep a finished session's
    // folder forever: the caller asked for this removal, so unlock it and go on.
    await git(cmd.repoPath, ["worktree", "unlock", path]);
    info = { ...info, locked: false };
  }
  if (cmd.expected) {
    await checkExpected(path, cmd.expected, cleanup, cmd.release === true);
    return info;
  }
  if (await isDirty(path)) {
    throw new CommandError(
      "worktree_dirty",
      `${path} has uncommitted changes; commit them or remove it with force`,
    );
  }
  return info;
}

/** A path as Git compares it on this platform (case-insensitive on Windows). */
function comparable(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Drop the registration of a checkout whose folder is gone, and only that one: `git worktree
 * prune` would also drop every other registration whose folder is temporarily missing (an
 * unmounted drive), so the matching admin entry is removed by name instead. The branch is
 * never deleted (the task can still be restored from it).
 */
export async function forgetWorktree(repo: string, path: string): Promise<void> {
  const info = await worktreeState(repo, path);
  if (!info.registered || info.state !== "missing" || info.locked) return;
  const common = await gitText(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const dir = join(common, "worktrees");
  const target = comparable(path);
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const link = await readFile(join(dir, name, "gitdir"), "utf8").catch(() => null);
    // The admin entry's gitdir file points at <worktree>/.git.
    if (!link || comparable(dirname(resolve(link.trim()))) !== target) continue;
    await rm(join(dir, name), { recursive: true, force: true });
    return;
  }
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
    // A lock left on a removed or half-removed folder would keep its record forever.
    if (info.locked) await git(cmd.repoPath, ["worktree", "unlock", path]).catch(() => undefined);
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
