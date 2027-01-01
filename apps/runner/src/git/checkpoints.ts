import { randomBytes } from "node:crypto";
import { copyFile, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DiffFileStat } from "@codeden/contracts";
import { CommandError } from "../errors";
import { diffTrees, parseNameStatus } from "./diff";
import { git, gitText, splitNul } from "./exec";

/** Root of all checkpoint refs. */
export const CHECKPOINT_ROOT = "refs/codeden/checkpoints";

const IDENTITY = {
  GIT_AUTHOR_NAME: "CodeDen",
  GIT_AUTHOR_EMAIL: "codeden@localhost",
  GIT_COMMITTER_NAME: "CodeDen",
  GIT_COMMITTER_EMAIL: "codeden@localhost",
};

/** A session id made safe for use as one ref path component. */
export function refComponent(sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "_");
  return safe.length > 0 ? safe : "_";
}

export function checkpointRef(sessionId: string, index: number): string {
  return `${CHECKPOINT_ROOT}/${refComponent(sessionId)}/${index}`;
}

export interface CheckpointInfo {
  index: number;
  ref: string;
  commit: string;
  createdAt: string;
}

/** Repository top level of `cwd`, as a native absolute path. */
export async function topLevel(cwd: string): Promise<string> {
  return resolve(await gitText(cwd, ["rev-parse", "--show-toplevel"]));
}

/**
 * Copy the index for use as a temporary index, keeping its modification time. Git trusts an
 * entry's cached stat data only when the entry is older than the index file; an entry written
 * in the same timestamp tick as the index is "racily clean" and its content is re-read. A
 * copy stamped with the current time (Linux `copyFile` does that) would make such entries
 * look safe, and a same-size rewrite in that tick would be missed by diffs and checkpoints.
 */
async function copyIndex(realIndex: string, tmp: string): Promise<void> {
  try {
    await copyFile(realIndex, tmp);
  } catch {
    return; // no index yet in a fresh repo
  }
  const { atime, mtime } = await stat(realIndex);
  // Millisecond precision rounds down, which only ever makes more entries racy (re-read).
  await utimes(tmp, atime, mtime);
}

/** A path with a Windows device name in it, such as `nul` or `logs/con.txt`. */
const RESERVED_NAME =
  /(?:^|\/)(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:[ .:][^/]*)?(?:\/|$)/i;

const isReservedName = (path: string): boolean => RESERVED_NAME.test(path);

/**
 * Untracked files Git can't read because Windows takes their name for a device (a shell
 * redirect to `nul` leaves one), which fails a whole `git add`. Each is tried by itself, so one
 * Git can read is never left out, and a file with any other name never is.
 */
async function unreadableReserved(top: string, env: Record<string, string>): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const out = await git(top, ["ls-files", "-z", "--others", "--exclude-standard"]);
  const unreadable: string[] = [];
  for (const path of splitNul(out.stdout).filter(isReservedName)) {
    try {
      await git(top, ["add", "--", path], { env: { ...env, GIT_LITERAL_PATHSPECS: "1" } });
    } catch (error) {
      if (!(error instanceof CommandError) || error.code !== "git_failed") throw error;
      unreadable.push(path);
    }
  }
  return unreadable;
}

/**
 * Write the full working tree (tracked + untracked, minus ignored files unless named in
 * `includeIgnored`) as a tree object using a temporary index seeded from a copy of the real
 * one (for its stat cache). The user's index, HEAD and branch are never modified.
 */
export async function snapshotTree(cwd: string): Promise<string> {
  return (await snapshotWorkingTree(cwd)).tree;
}

/**
 * Force-add the named ignored entries into the temporary index, one by one if Git refuses
 * the batch. Entries it still can't read (a reserved name) come back as skipped, so the
 * caller reports them instead of silently dropping them.
 */
async function addIgnored(
  top: string,
  env: Record<string, string>,
  entries: readonly string[],
): Promise<string[]> {
  const add = (paths: readonly string[]) =>
    git(top, ["add", "-f", "--", ...paths], {
      env: { ...env, GIT_LITERAL_PATHSPECS: "1" },
      timeoutMs: 10 * 60_000,
    });
  try {
    await add(entries);
    return [];
  } catch (error) {
    if (!(error instanceof CommandError) || error.code !== "git_failed") throw error;
    const skipped: string[] = [];
    for (const entry of entries) {
      try {
        await add([entry]);
      } catch (single) {
        if (!(single instanceof CommandError) || single.code !== "git_failed") throw single;
        skipped.push(entry);
      }
    }
    return skipped;
  }
}

/**
 * `snapshotTree`, with any untracked files it had to leave out (`unreadableReserved`).
 * Ignored entries listed in `includeIgnored` (tool state that may exist only here) are saved
 * into the tree too, and reported in `skipped` when Git cannot read them.
 */
export async function snapshotWorkingTree(
  cwd: string,
  options: { includeIgnored?: readonly string[] } = {},
): Promise<{ tree: string; skipped: string[] }> {
  const top = await topLevel(cwd);
  const realIndex = await gitText(top, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]);
  const tmp = join(tmpdir(), `codeden-index-${randomBytes(8).toString("hex")}`);
  try {
    await copyIndex(realIndex, tmp);
    const env = { GIT_INDEX_FILE: tmp };
    const add = (exclude: readonly string[]) =>
      git(top, ["add", "-A", "--", ".", ...exclude.map((p) => `:(top,exclude,literal)${p}`)], {
        env,
        timeoutMs: 10 * 60_000,
      });
    let skipped: string[] = [];
    try {
      await add([]);
    } catch (error) {
      if (!(error instanceof CommandError) || error.code !== "git_failed") throw error;
      skipped = await unreadableReserved(top, env);
      if (skipped.length === 0) throw error;
      await add(skipped);
    }
    const ignored = options.includeIgnored ?? [];
    if (ignored.length > 0) skipped = [...skipped, ...(await addIgnored(top, env, ignored))];
    return { tree: await gitText(top, ["write-tree"], { env }), skipped };
  } finally {
    await rm(tmp, { force: true });
    await rm(`${tmp}.lock`, { force: true });
  }
}

/** Resolve a ref to a commit id, or undefined when it doesn't exist. */
async function resolveCommit(cwd: string, ref: string): Promise<string | undefined> {
  try {
    return await gitText(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    return undefined;
  }
}

/** Existing checkpoints of a session, ordered by index. */
export async function listCheckpoints(cwd: string, sessionId: string): Promise<CheckpointInfo[]> {
  const prefix = `${CHECKPOINT_ROOT}/${refComponent(sessionId)}/`;
  const out = await git(cwd, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(creatordate:iso-strict)",
    prefix,
  ]);
  const result: CheckpointInfo[] = [];
  for (const line of out.stdout.toString("utf8").split("\n")) {
    if (!line) continue;
    const [ref = "", commit = "", date = ""] = line.split("\0");
    const index = Number(ref.slice(prefix.length));
    if (!Number.isInteger(index) || index < 0) continue;
    result.push({ index, ref, commit, createdAt: new Date(date).toISOString() });
  }
  return result.sort((a, b) => a.index - b.index);
}

/** Next free checkpoint index for a session (0 when none exist). */
export async function nextCheckpointIndex(cwd: string, sessionId: string): Promise<number> {
  const existing = await listCheckpoints(cwd, sessionId);
  return (existing.at(-1)?.index ?? -1) + 1;
}

/**
 * Snapshot the working tree into `refs/codeden/checkpoints/<session>/<index>` (§9):
 * temporary index -> `write-tree` -> `commit-tree` -> `update-ref`. The parent is the
 * previous checkpoint (or HEAD for the first), so `git log <ref>` walks the turns.
 */
export async function createCheckpoint(
  cwd: string,
  sessionId: string,
  index: number,
  turnId?: string,
): Promise<CheckpointInfo> {
  const tree = await snapshotTree(cwd);
  const parent =
    (index > 0 ? await resolveCommit(cwd, checkpointRef(sessionId, index - 1)) : undefined) ??
    (await resolveCommit(cwd, "HEAD"));
  const message = [
    `CodeDen checkpoint ${index}`,
    "",
    `Session: ${sessionId}`,
    ...(turnId ? [`Turn: ${turnId}`] : []),
  ].join("\n");
  const commit = await gitText(
    cwd,
    ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"],
    { env: IDENTITY, input: `${message}\n` },
  );
  const ref = checkpointRef(sessionId, index);
  await git(cwd, ["update-ref", "-m", "codeden checkpoint", ref, commit]);
  return { index, ref, commit, createdAt: new Date().toISOString() };
}

async function checkpointCommit(cwd: string, sessionId: string, index: number): Promise<string> {
  const commit = await resolveCommit(cwd, checkpointRef(sessionId, index));
  if (!commit) {
    throw new CommandError("unknown_checkpoint", `Checkpoint ${index} of ${sessionId} not found`);
  }
  return commit;
}

/** Diff checkpoint `from` against checkpoint `to`, or against the current working tree. */
export async function diffCheckpoints(
  cwd: string,
  sessionId: string,
  from: number,
  to?: number,
): Promise<{ diff: string; files: DiffFileStat[] }> {
  const fromCommit = await checkpointCommit(cwd, sessionId, from);
  const target =
    to === undefined ? await snapshotTree(cwd) : await checkpointCommit(cwd, sessionId, to);
  return diffTrees(cwd, fromCommit, target);
}

/**
 * Make files (all, or those under `paths`) match checkpoint `index`: changed and removed
 * files are written back from the checkpoint through a temporary index
 * (`read-tree` + `checkout-index`), and files that did not exist then are deleted.
 * The user's index and branch are untouched; ignored files are left alone.
 */
export async function restoreFiles(
  cwd: string,
  sessionId: string,
  index: number,
  paths?: string[],
): Promise<{ restored: string[]; deleted: string[] }> {
  const top = await topLevel(cwd);
  const commit = await checkpointCommit(top, sessionId, index);
  const current = await snapshotTree(top);
  const spec = paths && paths.length > 0 ? ["--", ...paths] : [];
  const changes = parseNameStatus(
    (
      await git(top, ["diff", "--name-status", "-z", "--no-renames", current, commit, ...spec], {
        env: { GIT_LITERAL_PATHSPECS: "1" },
      })
    ).stdout,
  );
  const restored = changes.filter((c) => c.status !== "deleted").map((c) => c.path);
  const deleted = changes.filter((c) => c.status === "deleted").map((c) => c.path);

  // Restores first, deletions last, each step aborting on its first failure: a file locked by
  // a dev server or terminal (common on Windows) then fails before anything is deleted, and
  // the caller rolls the tree back from the safety checkpoint it took before calling this
  // (a mid-restore failure must never leave a half-restored tree behind).
  if (restored.length > 0) {
    const tmp = join(tmpdir(), `codeden-index-${randomBytes(8).toString("hex")}`);
    try {
      const env = { GIT_INDEX_FILE: tmp };
      await git(top, ["read-tree", commit], { env });
      await git(top, ["checkout-index", "-f", "-z", "--stdin"], {
        env,
        input: `${restored.join("\0")}\0`,
      });
    } finally {
      await rm(tmp, { force: true });
    }
  }
  for (const path of deleted) await rm(join(top, path), { force: true });
  return { restored, deleted };
}

/** Delete all checkpoint refs of a session. */
export async function deleteCheckpoints(cwd: string, sessionId: string): Promise<void> {
  const refs = (await listCheckpoints(cwd, sessionId)).map((c) => c.ref);
  if (refs.length === 0) return;
  await git(cwd, ["update-ref", "--stdin", "-z"], {
    input: refs.map((r) => `delete ${r}\0\0`).join(""),
  });
}
