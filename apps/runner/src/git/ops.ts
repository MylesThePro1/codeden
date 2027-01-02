import type { GitStashEntry, RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import { CommandError } from "../errors";
import { snapshotTree } from "./checkpoints";
import { diffTrees } from "./diff";
import { git, gitOk, gitText, splitNul } from "./exec";

/** Parse `git status --porcelain=v2 --branch -z`. */
export function parseStatus(out: Buffer | string): RunnerCommandResult<"git.status"> {
  const fields = splitNul(out);
  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: Array<{ path: string; status: string }> = [];
  const xy = (code: string) => code.replace(/\./g, " ");
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i] ?? "";
    if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length);
      branch = head === "(detached)" ? null : head;
    } else if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+) -(\d+)/.exec(line);
      ahead = Number(match?.[1] ?? 0);
      behind = Number(match?.[2] ?? 0);
    } else if (line.startsWith("1 ")) {
      const parts = line.split(" ");
      files.push({ status: xy(parts[1] ?? ""), path: parts.slice(8).join(" ") });
    } else if (line.startsWith("2 ")) {
      const parts = line.split(" ");
      files.push({ status: xy(parts[1] ?? ""), path: parts.slice(9).join(" ") });
      i++; // original path follows as its own field
    } else if (line.startsWith("u ")) {
      const parts = line.split(" ");
      files.push({ status: xy(parts[1] ?? ""), path: parts.slice(10).join(" ") });
    } else if (line.startsWith("? ")) {
      files.push({ status: "??", path: line.slice(2) });
    }
  }
  return { branch, ahead, behind, files };
}

export async function status(cwd: string): Promise<RunnerCommandResult<"git.status">> {
  const out = await git(cwd, [
    "status",
    "--porcelain=v2",
    "--branch",
    "-z",
    "--untracked-files=all",
  ]);
  return parseStatus(out.stdout);
}

/** Recent commits, newest first. NUL delimiters keep author names and subjects unambiguous. */
export async function log(
  cmd: RunnerCommandOf<"git.log">,
): Promise<RunnerCommandResult<"git.log">> {
  const format = "%H%x00%h%x00%s%x00%an%x00%aI%x00%cI";
  const base = cmd.base ?? cmd.fromRef;
  const revision = base === undefined ? (cmd.toRef ?? "HEAD") : `${base}..${cmd.toRef ?? "HEAD"}`;
  const out = await git(
    cmd.cwd,
    [
      "log",
      "-z",
      `--format=${format}`,
      `--max-count=${cmd.limit ?? 20}`,
      "--end-of-options",
      revision,
    ],
    { okCodes: [0, 128] },
  );
  if (out.code === 128) {
    if (!(await gitOk(cmd.cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]))) {
      return { commits: [], base: base ?? null };
    }
    throw new CommandError("git_failed", `git log failed (128): ${out.stderr || "no output"}`);
  }
  const fields = splitNul(out.stdout);
  const fieldsPerCommit = 6;
  if (fields.length % fieldsPerCommit !== 0) {
    throw new CommandError("git_failed", "git log returned incomplete commit metadata");
  }
  const commits: RunnerCommandResult<"git.log">["commits"] = [];
  for (let i = 0; i < fields.length; i += fieldsPerCommit) {
    const authoredAt = new Date(fields[i + 4] ?? "");
    const date = new Date(fields[i + 5] ?? "");
    if (Number.isNaN(authoredAt.getTime()) || Number.isNaN(date.getTime())) {
      throw new CommandError("git_failed", "git log returned an invalid commit date");
    }
    commits.push({
      sha: fields[i] ?? "",
      shortSha: fields[i + 1] ?? "",
      subject: fields[i + 2] ?? "",
      authorName: fields[i + 3] ?? "",
      authoredAt: authoredAt.toISOString(),
      date: date.toISOString(),
    });
  }
  return { commits, base: base ?? null };
}

/** The repository's default branch: `origin/HEAD`, else `main`/`master`, else the current branch. */
export async function defaultBranch(cwd: string): Promise<string | null> {
  try {
    const remoteHead = await gitText(cwd, [
      "symbolic-ref",
      "--quiet",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
    if (remoteHead) return remoteHead.replace(/^origin\//, "");
  } catch {
    // no origin/HEAD
  }
  for (const name of ["main", "master"]) {
    if (await gitOk(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`])) return name;
  }
  return currentBranch(cwd);
}

/** The checked-out branch, null when HEAD is detached. Throws `not_a_repo` outside git. */
export async function currentBranch(cwd: string): Promise<string | null> {
  try {
    return (await gitText(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])) || null;
  } catch (error) {
    // Not "detached": a folder outside git has no HEAD at all (a push says so, #426).
    if (error instanceof CommandError && error.code === "not_a_repo") throw error;
    return null; // detached
  }
}

export async function branches(
  cmd: RunnerCommandOf<"git.branches">,
): Promise<RunnerCommandResult<"git.branches">> {
  const refs = cmd.includeRemote ? ["refs/heads", "refs/remotes"] : ["refs/heads"];
  const out = await gitText(cmd.cwd, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(upstream:short)",
    ...refs,
  ]);
  const list: RunnerCommandResult<"git.branches">["branches"] = [];
  for (const line of out.split("\n")) {
    if (!line) continue;
    const [ref = "", commit = "", upstream = ""] = line.split("\0");
    if (ref.startsWith("refs/remotes/") && ref.endsWith("/HEAD")) continue;
    const remote = ref.startsWith("refs/remotes/");
    const name = ref.replace(remote ? /^refs\/remotes\// : /^refs\/heads\//, "");
    list.push({ name, remote, commit, upstream: upstream || null });
  }
  return {
    current: await currentBranch(cmd.cwd),
    defaultBranch: await defaultBranch(cmd.cwd),
    branches: list,
  };
}

/**
 * Parse `git merge-tree --write-tree --name-only` output: the tree OID line, then the
 * conflicted paths (one per line) up to the blank line before the informational messages.
 */
export function parseMergeTreeConflicts(out: Buffer | string): string[] {
  const lines = out.toString().split(/\r?\n/).slice(1);
  const paths: string[] = [];
  for (const raw of lines) {
    if (raw === "") break;
    const path = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    if (path) paths.push(path);
  }
  return paths;
}

/**
 * The paths a merge of `headRef` into `baseRef` would actually conflict on, without touching
 * the working tree or index (#130 merge-fix stop detection). Exit 1 is conflicts, not failure.
 */
export async function mergeConflicts(
  cmd: RunnerCommandOf<"git.conflicts">,
): Promise<RunnerCommandResult<"git.conflicts">> {
  const out = await git(
    cmd.cwd,
    ["merge-tree", "--write-tree", "--name-only", cmd.baseRef, cmd.headRef],
    { okCodes: [0, 1], timeoutMs: 120_000 },
  );
  return { paths: parseMergeTreeConflicts(out.stdout) };
}

/** Stage all changes (or `paths`) and commit. Returns null when nothing was staged. */
export async function commit(
  cmd: RunnerCommandOf<"git.commit">,
): Promise<RunnerCommandResult<"git.commit">> {
  const spec = cmd.paths && cmd.paths.length > 0 ? cmd.paths : ["."];
  await git(cmd.cwd, ["add", "-A", "--", ...spec]);
  const staged = await git(cmd.cwd, ["diff", "--cached", "--quiet"], { okCodes: [0, 1] });
  if (staged.code === 0) return { commit: null };
  await git(cmd.cwd, ["commit", "-q", "-F", "-"], { input: cmd.message, timeoutMs: 5 * 60_000 });
  return { commit: await gitText(cmd.cwd, ["rev-parse", "HEAD"]) };
}

export async function push(
  cmd: RunnerCommandOf<"git.push">,
): Promise<RunnerCommandResult<"git.push">> {
  const remote = cmd.remote ?? "origin";
  // Never let a name be read as an option (`--receive-pack=...` runs a command).
  if (remote.startsWith("-")) {
    throw new CommandError("invalid_argument", `A remote cannot start with '-': ${remote}`);
  }
  if (cmd.branch?.startsWith("-")) {
    throw new CommandError("invalid_argument", `A branch cannot start with '-': ${cmd.branch}`);
  }
  const current = await currentBranch(cmd.cwd);
  const branch = cmd.branch ?? current;
  if (!branch) throw new CommandError("detached_head", "Cannot push a detached HEAD");
  if (branch.startsWith("-")) {
    throw new CommandError("invalid_argument", `A branch cannot start with '-': ${branch}`);
  }
  const args = ["push"];
  if (cmd.setUpstream !== false) args.push("-u");
  if (cmd.forceWithLease) args.push("--force-with-lease");
  // `--` ends the options: the remote and refspec are always names, even if they start with `-`.
  args.push("--", remote, branch === current ? branch : `HEAD:refs/heads/${branch}`);
  await git(cmd.cwd, args, { timeoutMs: 5 * 60_000, credential: cmd.credential });
  return { remote, branch };
}

/** The `git stash list` fields, NUL-separated: selector, commit, message and date. */
const STASH_LIST_FORMAT = "%gd%x00%H%x00%gs%x00%cI";

/** Parse `git stash list --format=…` output into stash entries. */
export function parseStashList(out: Buffer | string): GitStashEntry[] {
  const text = typeof out === "string" ? out : out.toString("utf8");
  const entries: GitStashEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const [selector = "", sha = "", message = "", createdAt = ""] = line.split("\0");
    const match = /^stash@\{(\d+)\}$/.exec(selector);
    if (match && sha !== "" && message !== "" && createdAt !== "") {
      // Git's date is an offset ISO string; the contract's Timestamp is UTC "Z".
      const at = Date.parse(createdAt);
      if (!Number.isNaN(at)) {
        entries.push({
          index: Number(match[1]),
          sha,
          message,
          createdAt: new Date(at).toISOString(),
        });
      }
    }
  }
  return entries;
}

/** The stash entries of a folder (`git stash list`), newest first: `stash@{0}` is the newest. */
async function listStashes(cwd: string): Promise<GitStashEntry[]> {
  const out = await git(cwd, ["stash", "list", `--format=${STASH_LIST_FORMAT}`]);
  return parseStashList(out.stdout);
}

/**
 * `git.stash`: list, push (an optional message) and pop, apply or drop a stash by index
 * (`stash@{n}`). Every action returns the resulting stash list; `push` on a clean tree is an
 * explicit "nothing to stash", not a failure.
 */
export async function stash(
  cmd: RunnerCommandOf<"git.stash">,
): Promise<RunnerCommandResult<"git.stash">> {
  switch (cmd.action) {
    case "list":
      return { stashes: await listStashes(cmd.cwd) };
    case "push": {
      // Push needs working-tree changes: an explicit "nothing to stash", not a failure.
      // Untracked files count (they are uncommitted), so the push includes them (-u).
      const { files } = await status(cmd.cwd);
      if (files.length === 0) {
        return { stashes: await listStashes(cmd.cwd), nothingToStash: true };
      }
      const args = ["stash", "push", "-u"];
      // `--message=<msg>` keeps a message that starts with '-' from being read as an option.
      // `git stash push` has no editor to invoke (the runner's git sets GIT_EDITOR=true).
      if (cmd.message !== undefined) args.push(`--message=${cmd.message}`);
      await git(cmd.cwd, args);
      return { stashes: await listStashes(cmd.cwd) };
    }
    case "pop":
    case "apply":
    case "drop": {
      if (cmd.index === undefined) {
        throw new CommandError("invalid_argument", `${cmd.action} needs an index`);
      }
      const entries = await listStashes(cmd.cwd);
      if (!entries.some((entry) => entry.index === cmd.index)) {
        throw new CommandError("stash_index_out_of_range", `No stash at index ${cmd.index}`);
      }
      // The index is validated above, so the ref is always in range.
      await git(cmd.cwd, ["stash", cmd.action, `stash@{${cmd.index}}`]);
      return { stashes: await listStashes(cmd.cwd) };
    }
  }
}

/** `fromRef..toRef`, or `fromRef` against the working tree (incl. untracked files). */
export async function diff(
  cmd: RunnerCommandOf<"git.diff">,
): Promise<RunnerCommandResult<"git.diff">> {
  const to = cmd.toRef ?? (await snapshotTree(cmd.cwd));
  return diffTrees(cmd.cwd, cmd.fromRef, to);
}

/** The commit two refs last shared, or null when they share no history. */
export async function mergeBase(
  cmd: RunnerCommandOf<"git.mergeBase">,
): Promise<RunnerCommandResult<"git.mergeBase">> {
  const out = await git(cmd.cwd, ["merge-base", cmd.a, cmd.b], { okCodes: [0, 1] });
  const sha = out.stdout.toString("utf8").trim();
  return { sha: sha || null };
}
