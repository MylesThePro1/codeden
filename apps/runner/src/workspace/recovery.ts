import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type {
  ProjectCleanup,
  RecoveryPoint,
  RunnerCommandOf,
  RunnerCommandResult,
  WorkspaceBlockerCode,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { snapshotWorkingTree } from "../git/checkpoints";
import { git, gitText, splitNul } from "../git/exec";
import { currentBranch, defaultBranch } from "../git/ops";
import { classifyIgnored } from "./ignored";
import { isManagedWorktreePath, managedRootOf, worktreeRootsOf } from "./trash";
import { adminEntryOf, repairWorktree } from "./worktree-state";

type Inspect = RunnerCommandOf<"workspace.inspect">;
type Result = RunnerCommandResult<"workspace.inspect">;
const refuse = (why: string) => new CommandError("workspace_protected", why);
/** The checkout moved under the release: a later attempt can find it settled. */
const changed = (why: string) => new CommandError("workspace_changed", why);
const EMPTY_CLEANUP: ProjectCleanup = { teardown: [], disposable: [] };
/** The head as a person reads it in a message. */
const short = (sha: string) => sha.slice(0, 12);
/** Every entry, up to a readable length, then how many were left out. */
function names(list: readonly string[]): string {
  let shown = "";
  let count = 0;
  for (const name of list) {
    const next = shown ? `${shown}, ${name}` : name;
    if (next.length > 1_500) break;
    shown = next;
    count++;
  }
  return count < list.length ? `${shown} (and ${list.length - count} more)` : shown;
}
const prefix = (id: string) =>
  `refs/codeden/recovery/${createHash("sha256").update(id).digest("hex")}/`;
async function pin(cwd: string, id: string, sha: string) {
  const ref = prefix(id) + sha;
  await git(cwd, ["update-ref", ref, sha]);
  if ((await gitText(cwd, ["rev-parse", "--verify", ref])) !== sha)
    throw refuse("Could not verify the recovery reference");
}
async function verify(cwd: string, id: string, r: RecoveryPoint) {
  for (const sha of [r.head, r.index, r.tree]) {
    if (!sha) continue;
    if ((await gitText(cwd, ["rev-parse", "--verify", prefix(id) + sha])) !== sha)
      throw refuse("Missing recovery reference");
    await git(cwd, ["cat-file", "-e", `${sha}^{tree}`]);
  }
}
async function files(cwd: string) {
  const changes = await git(cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  return changes.stdout.length > 0;
}
export interface Hazard {
  code: WorkspaceBlockerCode;
  message: string;
}
interface Hazards {
  found: Hazard | null;
  /** Ignored entries that may exist only here (unknown, not declared disposable). */
  ignored: string[];
}

/**
 * Unknown ignored files may be the only copy: allow regenerable build/cache output, a project's
 * disposable globs, and anything a project's teardown commands are declared to clean up. Even
 * when teardown allows them, `ignored` names them so a save can put them in the recovery point.
 */
async function hazards(cwd: string, cleanup: ProjectCleanup = EMPTY_CLEANUP): Promise<Hazards> {
  const meta = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);
  for (const f of [
    "index.lock",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
    "info/sparse-checkout",
  ]) {
    if (existsSync(join(meta, f)))
      return {
        found: { code: "git_state", message: "Git operation or sparse checkout needs attention" },
        ignored: [],
      };
  }
  if (existsSync(join(cwd, ".gitmodules")) || (await gitText(cwd, ["ls-files", "--unmerged"])))
    return {
      found: { code: "submodules", message: "Submodules or unresolved files need inspection" },
      ignored: [],
    };
  const flags = (await git(cwd, ["ls-files", "-v", "-z"])).stdout.toString().split("\0");
  if (flags.some((f) => /^[a-zS] /.test(f)))
    return {
      found: { code: "index_flags", message: "Index flags may hide local changes" },
      ignored: [],
    };
  const ignored = await classifyIgnored(cwd, cleanup.disposable);
  if (ignored.unknown.length > 0 && cleanup.teardown.length === 0) {
    return {
      found: {
        code: "ignored_files",
        message: `Ignored files that may exist only here: ${names(ignored.unknown)}`,
      },
      ignored: ignored.unknown,
    };
  }
  return { found: null, ignored: ignored.unknown };
}

/** The worktree's tracked changes, by path (renames name the new path). */
async function trackedChanges(cwd: string): Promise<string[]> {
  const fields = splitNul(
    (await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=no"])).stdout,
  );
  const changed: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i] ?? "";
    if (!field) continue;
    changed.push(field.slice(3));
    // In -z format a rename or copy is followed by its original path as its own field.
    if (/[RC]/.test(field.slice(0, 2))) i++;
  }
  return changed;
}

/** A remote-tracking ref containing `head`, origin first. */
async function remoteContaining(cwd: string, head: string): Promise<string | null> {
  const out = await gitText(cwd, [
    "for-each-ref",
    "--contains",
    head,
    "--format=%(refname)",
    "refs/remotes/",
  ]).catch(() => "");
  const refs = out.split(/\r?\n/).filter(Boolean);
  return refs.find((r) => r.startsWith("refs/remotes/origin/")) ?? refs[0] ?? null;
}

/** Commits of HEAD that no remote holds (no remotes: that the default branch doesn't). */
async function commitsOutside(cwd: string, repo: string, branch: string | null): Promise<string[]> {
  const remotes = (await gitText(cwd, ["remote"]).catch(() => "")).split(/\r?\n/).filter(Boolean);
  const exclude: string[] = [];
  if (remotes.length > 0) exclude.push("--remotes");
  else {
    const base = await defaultBranch(repo).catch(() => null);
    // Never exclude the very branch being released: its own commits would all look merged.
    if (base && base !== branch) exclude.push(base);
  }
  const out = await gitText(cwd, [
    "rev-list",
    "--oneline",
    "HEAD",
    ...(exclude.length ? ["--not", ...exclude] : []),
  ]);
  return out.split(/\r?\n/).filter(Boolean);
}

interface Drift {
  blocker?: { code: WorkspaceBlockerCode; message: string };
  /** Why the checkout may be released despite the branch it records not being checked out. */
  reason?: string;
  /** Tracked files have uncommitted changes (the blocker is about them, not commits). */
  trackedChanges?: boolean;
}

/** At most `max` entries, one per line, with a count for the rest. */
function lines(list: readonly string[], max = 6): string {
  const shown = list.slice(0, max).join("; ");
  return list.length > max ? `${shown}; and ${list.length - max} more` : shown;
}

/**
 * The branch recorded for a session is not the one checked out (it moved, was rebased or
 * merged elsewhere, or HEAD detached). Release is safe only when tracked files are clean and
 * the head is pushed or has no unmerged commits; otherwise the message says exactly what
 * differs -- the checked-out branch or detached head, the commits off origin and the dirty
 * tracked files -- so Keep or Release anyway is an informed choice.
 */
async function drift(
  cwd: string,
  repo: string,
  branch: string | null,
  head: string,
  checkedOut: string | null,
): Promise<Drift> {
  const subject = (await gitText(cwd, ["log", "-1", "--format=%s"]).catch(() => "")).trim();
  const where = checkedOut
    ? `\`${checkedOut}\` is checked out at ${short(head)}${subject ? ` (${subject})` : ""}`
    : `HEAD is detached at ${short(head)}${subject ? ` (${subject})` : ""}`;
  const recorded = branch ? `the session's branch \`${branch}\`` : "the session recorded no branch";
  const changed = await trackedChanges(cwd);
  if (changed.length > 0)
    return {
      trackedChanges: true,
      blocker: {
        code: "branch_changed",
        message: `Branch changed or detached: ${recorded} is not checked out (${where}), and tracked files have uncommitted changes: ${names(changed)}. Commit or discard them, keep the worktree, or release it anyway (the branch and its commits stay).`,
      },
    };
  const remote = await remoteContaining(cwd, head);
  if (remote)
    return {
      reason: `the branch moved or detached, but ${short(head)} is pushed (${remote.replace("refs/remotes/", "")})`,
    };
  const outside = await commitsOutside(cwd, repo, branch);
  if (outside.length === 0)
    return { reason: `the branch moved or detached, but ${short(head)} has no unmerged commits` };
  return {
    trackedChanges: false,
    blocker: {
      code: "branch_changed",
      message: `Branch changed or detached: ${recorded} is not checked out (${where}). ${outside.length} commit${outside.length === 1 ? " is" : "s are"} not on origin: ${lines(outside)}. Push the branch, keep the worktree, or release it anyway (the branch stays).`,
    },
  };
}
/**
 * The checkout's folder is already gone, so nothing in it can be lost and the release only
 * drops Git's record of it. The branch tip is pinned as for a clean release, so the task can
 * still be restored from it.
 */
async function missingCheckout(cmd: Inspect, empty: Result): Promise<Result> {
  const { repoPath: repo, path, branch, sessionId: id } = cmd;
  const result: Result = { ...empty, missing: true };
  const tip = branch
    ? await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
        okCodes: [0, 1],
      })
    : undefined;
  const head = tip?.code === 0 ? tip.stdout.toString().trim() : "";
  if (head) Object.assign(result, { head, branch });
  if (!cmd.reserve) return result;
  // The branch is the normal way back. The admin record can also hold the only name of a
  // detached HEAD and of staged changes (the index): before it is dropped, pin them too.
  const admin = await adminEntryOf(repo, path);
  const rawHead = admin ? (await readFile(join(admin, "HEAD"), "utf8").catch(() => "")).trim() : "";
  const adminHead = rawHead.startsWith("ref: ")
    ? await gitText(repo, ["rev-parse", "--verify", rawHead.slice(5)]).catch(() => "")
    : rawHead;
  if (!head && !adminHead) return result;
  const pinned = new Set<string>([adminHead, head].filter(Boolean));
  let indexTree = "";
  const indexFile = admin ? join(admin, "index") : "";
  if (indexFile && existsSync(indexFile)) {
    indexTree = await gitText(repo, ["write-tree"], {
      env: { GIT_INDEX_FILE: indexFile },
    }).catch(() => "");
    if (indexTree) pinned.add(indexTree);
  }
  for (const sha of pinned) await pin(repo, id, sha);
  if (!head) return result;
  const recovery: RecoveryPoint = {
    head,
    branch: branch as string,
    // The index's own tree is restorable when it belongs to the checked-out tip.
    ...(indexTree && adminHead === head ? { index: indexTree, tree: indexTree } : {}),
  };
  await verify(repo, id, recovery);
  return { ...result, recovery };
}
export async function inspectWorkspace(
  cmd: Inspect,
  home: string,
  roots?: readonly string[],
  cleanup: ProjectCleanup = EMPTY_CLEANUP,
): Promise<Result> {
  const { repoPath: repo, path, branch, sessionId: id } = cmd;
  const release = cmd.release === true;
  const result: Result = {
    blocker: null,
    head: null,
    branch: null,
    changes: false,
    bytes: 0,
    singleLinkBytes: 0,
  };
  const blocked = (blocker: string, blockerCode?: WorkspaceBlockerCode) => ({
    ...result,
    blocker,
    ...(blockerCode ? { blockerCode } : {}),
  });
  if (!isManagedWorktreePath(home, path, roots)) return blocked("Outside CodeDen storage", "path");
  if (cmd.retire) {
    const r = cmd.retire;
    if (!branch || branch !== r.branch || !branch.startsWith("codeden/") || existsSync(path))
      return blocked("Only released task branches can be retired", "checkout");
    await verify(repo, id, r);
    const ref = `refs/heads/${branch}`;
    const list = await gitText(repo, ["worktree", "list", "--porcelain"]);
    if (list.split(/\r?\n/).includes(`branch ${ref}`)) return blocked("Branch in use", "checkout");
    if ((await gitText(repo, ["rev-parse", "--verify", ref])) !== r.head)
      return blocked("Branch moved since release", "checkout");
    await git(repo, ["update-ref", "-d", ref, r.head]);
    return result;
  }
  const info = await repairWorktree(repo, path);
  // The managed root this checkout lives under. A missing one (an unmounted drive, a moved
  // CodeDen home) must never be read as "the checkout is gone, release it".
  const root = managedRootOf(path, worktreeRootsOf(home, roots)) ?? join(home, "wt");
  if (info.state === "missing") {
    // A lock on a folder that is gone protects nothing: the removal unlocks and prunes it.
    if (!existsSync(root)) return blocked("CodeDen storage is unavailable", "path");
    return missingCheckout(cmd, result);
  }
  if (info.containsOther)
    return blocked(
      `Another checkout lies inside this folder (${info.nestedPath ?? "the repository or another worktree"}); move it out first`,
      "nested",
    );
  // A half-deleted folder inside CodeDen's storage is an interrupted removal, not a live
  // checkout: the removal deletes what is left and drops its record. Not here: the record
  // still names a detached HEAD and staged changes, which must be pinned first (#439).
  if (info.state === "orphan" && isManagedWorktreePath(home, path, roots)) {
    if (!existsSync(root)) return blocked("CodeDen storage is unavailable", "path");
    return missingCheckout(cmd, result);
  }
  if (info.state !== "registered")
    return blocked("Unverified checkout: it is not a linked worktree of this repository", "path");
  // A lock on a live checkout is the owner's: only an explicit release unlocks it.
  if (info.locked && !release)
    return blocked(
      "The checkout is locked. Release anyway unlocks it and removes the worktree; the branch stays.",
      "locked",
    );
  if (
    (await lstat(path)).isSymbolicLink() ||
    relative(await realpath(root), await realpath(path)) !== relative(resolve(root), resolve(path))
  )
    return blocked(
      "Storage path is redirected through a folder link; point the workspaces folder at the real folder instead",
      "path",
    );
  const common = async (cwd: string) =>
    realpath(await gitText(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  if ((await common(repo)) !== (await common(path)))
    return blocked("Checkout belongs to another repository", "checkout");
  result.branch = await currentBranch(path);
  const head = await gitText(path, ["rev-parse", "--verify", "HEAD"]);
  result.head = head;
  result.changes = await files(path);
  let releaseReason: string | undefined;
  if (!branch || result.branch !== branch) {
    const verdict = await drift(path, repo, branch, head, result.branch);
    // Release anyway (the user chose it): the reason is recorded and the recovery below keeps
    // the branch, the head and any changes, so only the worktree goes.
    if (verdict.blocker && !release)
      return {
        ...blocked(verdict.blocker.message, verdict.blocker.code),
        ...(verdict.trackedChanges !== undefined ? { trackedChanges: verdict.trackedChanges } : {}),
      };
    releaseReason = verdict.reason ?? verdict.blocker?.message;
  }
  const found = await hazards(path, cleanup);
  const hazardFound = found.found;
  // Ignored files that may exist only here are saved into the recovery point when there is
  // one to hold them (reserve "save" with a recorded branch): the release then deletes a
  // checkout whose tool state is recoverable. Hidden Git state, submodules and index flags
  // still need inspection first.
  const ignoredSaved = hazardFound?.code === "ignored_files" && cmd.reserve === "save" && !!branch;
  if (hazardFound && !ignoredSaved) return blocked(hazardFound.message, hazardFound.code);
  const noteFor = (ignored: readonly string[]) =>
    release
      ? (hazardFound?.message ?? `Ignored files saved to the recovery point: ${names(ignored)}`)
      : `Ignored files saved to the recovery point: ${names(ignored)}`;
  if (hazardFound || (cmd.reserve === "save" && !!branch && found.ignored.length > 0)) {
    const note = noteFor(found.ignored);
    releaseReason = releaseReason ? `${releaseReason}; ${note}` : note;
  }
  const inspected: Result = { ...result, ...(releaseReason ? { releaseReason } : {}) };
  if (!cmd.reserve) return inspected;
  if (inspected.changes && cmd.reserve !== "save") return inspected;
  // No recorded branch means no recovery point to restore changes from: refuse to save
  // nothing, and pin the head (its commits stay reachable) when there is nothing to save.
  if (!branch) {
    if (inspected.changes || found.ignored.length > 0)
      return blocked(
        "Branch changed or detached: uncommitted changes or ignored files exist, but the session recorded no branch to save them on. Commit or stash them, or keep the worktree.",
        "branch_changed",
      );
    await pin(repo, id, head);
    return inspected;
  }
  const recovery: RecoveryPoint = {
    head,
    branch,
    // The branch a drifted checkout actually has, so the final check compares what it found.
    ...(inspected.branch === branch ? {} : { checkedOut: inspected.branch }),
  };
  await pin(repo, id, recovery.head);
  const includeIgnored =
    cmd.reserve === "save" && found.ignored.length > 0 ? found.ignored : undefined;
  if (inspected.changes || includeIgnored) {
    recovery.index = await gitText(path, ["write-tree"]);
    const saved = await snapshotWorkingTree(path, includeIgnored ? { includeIgnored } : {});
    recovery.tree = saved.tree;
    if (saved.skipped.length > 0) {
      const note = `left out of the recovery point, as Git can't read a file with a Windows reserved name: ${names(saved.skipped)}`;
      inspected.releaseReason = inspected.releaseReason
        ? `${inspected.releaseReason}; ${note}`
        : note;
    }
    await pin(repo, id, recovery.index);
    await pin(repo, id, recovery.tree);
  }
  await verify(repo, id, recovery);
  return { ...inspected, recovery };
}
/** Re-read mutable state after stopping the provider and immediately before moving the directory. */
export async function checkExpected(
  path: string,
  r: RecoveryPoint,
  cleanup: ProjectCleanup = EMPTY_CLEANUP,
) {
  if (
    (await currentBranch(path)) !== (r.checkedOut === undefined ? r.branch : r.checkedOut) ||
    (await gitText(path, ["rev-parse", "HEAD"])) !== r.head
  )
    throw changed("The checkout changed during release");
  const found = await hazards(path, cleanup);
  // Unknown ignored files may go only when the saved tree holds them: the comparison below
  // then proves they are exactly what was saved, never new or changed work.
  if (found.found && (found.found.code !== "ignored_files" || !r.tree))
    throw refuse(found.found.message);
  if (r.tree) {
    const saved = await snapshotWorkingTree(
      path,
      found.ignored.length > 0 ? { includeIgnored: found.ignored } : {},
    );
    if ((await gitText(path, ["write-tree"])) !== r.index || saved.tree !== r.tree)
      throw changed("Changes were made while saving");
  } else if (await files(path)) throw changed("New uncommitted changes");
}
export async function recoverCheckout(repo: string, path: string, id: string, r: RecoveryPoint) {
  await verify(repo, id, r);
  if (existsSync(path)) {
    await checkExpected(path, r);
    return { cwd: path, branch: r.branch, created: false };
  }
  const ref = `refs/heads/${r.branch}`;
  const exists =
    (await git(repo, ["show-ref", "--verify", "--quiet", ref], { okCodes: [0, 1] })).code === 0;
  if (exists && (await gitText(repo, ["rev-parse", ref])) !== r.head)
    throw refuse("The saved branch has moved. Inspect it before restoring.");
  await git(
    repo,
    [
      "worktree",
      "add",
      ...(exists ? [path, r.branch] : ["--no-track", "-b", r.branch, path, r.head]),
    ],
    { timeoutMs: 600000 },
  );
  if (r.tree && r.index) {
    await git(path, ["restore", `--source=${r.tree}`, "--worktree", "--", "."]);
    await git(path, ["read-tree", r.index]);
  }
  // The restored checkout is on `branch`, whatever was checked out at release.
  await checkExpected(path, { ...r, checkedOut: undefined });
  return { cwd: path, branch: r.branch, created: true };
}
