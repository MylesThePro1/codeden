import type { RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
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
  const format = "%H%x00%h%x00%s%x00%an%x00%aI";
  const revision = cmd.base === undefined ? "HEAD" : `${cmd.base}..HEAD`;
  const out = await git(cmd.cwd, [
    "log",
    "-z",
    `--format=${format}`,
    `--max-count=${cmd.limit ?? 20}`,
    "--end-of-options",
    revision,
  ]);
  const fields = splitNul(out.stdout);
  const fieldsPerCommit = 5;
  if (fields.length % fieldsPerCommit !== 0) {
    throw new CommandError("git_failed", "git log returned incomplete commit metadata");
  }
  const commits: RunnerCommandResult<"git.log">["commits"] = [];
  for (let i = 0; i < fields.length; i += fieldsPerCommit) {
    const authoredAt = new Date(fields[i + 4] ?? "");
    if (Number.isNaN(authoredAt.getTime())) {
      throw new CommandError("git_failed", "git log returned an invalid author date");
    }
    commits.push({
      sha: fields[i] ?? "",
      shortSha: fields[i + 1] ?? "",
      subject: fields[i + 2] ?? "",
      authorName: fields[i + 3] ?? "",
      authoredAt: authoredAt.toISOString(),
    });
  }
  return { commits, base: cmd.base ?? null };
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

/** Recent commits of `cwd`, newest first. */
export async function log(
  cmd: RunnerCommandOf<"git.log">,
): Promise<RunnerCommandResult<"git.log">> {
  const limit = Math.max(1, Math.min(cmd.limit ?? 20, 100));
  const args = ["log", `--max-count=${limit}`, "--format=%H%x00%s%x00%cI"];
  if (cmd.fromRef) {
    args.push(`${cmd.fromRef}..${cmd.toRef ?? "HEAD"}`);
  } else if (cmd.toRef) {
    args.push(cmd.toRef);
  }
  let out = "";
  try {
    const result = await git(cmd.cwd, args, { okCodes: [0, 1, 128] });
    out = result.stdout.toString();
  } catch (error) {
    if (error instanceof CommandError && error.code === "not_a_repo") throw error;
    out = "";
  }
  const commits: RunnerCommandResult<"git.log">["commits"] = [];
  for (const line of out.split("\n")) {
    if (!line) continue;
    const [sha = "", subject = "", date = ""] = line.split("\0");
    if (!sha) continue;
    commits.push({ sha, subject, date });
  }
  return { commits };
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

/** `fromRef..toRef`, or `fromRef` against the working tree (incl. untracked files). */
export async function diff(
  cmd: RunnerCommandOf<"git.diff">,
): Promise<RunnerCommandResult<"git.diff">> {
  const to = cmd.toRef ?? (await snapshotTree(cmd.cwd));
  return diffTrees(cmd.cwd, cmd.fromRef, to);
}
