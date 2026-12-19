import { existsSync, lstatSync } from "node:fs";
import { cp, lstat, mkdir, realpath, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  firstLinkedComponent,
  type RunnerCommandOf,
  type RunnerCommandResult,
  worktreeLinkMessage,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { git, gitText } from "../git/exec";
import { currentBranch } from "../git/ops";
import { deleteTree, errorCode } from "./delete-tree";
import { managedRootOf, worktreeRootsOf } from "./trash";
import { worktreeState } from "./worktree-state";

type Move = RunnerCommandOf<"workspace.move">;
type Result = RunnerCommandResult<"workspace.move">;

const fail = (why: string) => new CommandError("workspace_move_failed", why);
const linkedOf = (root: string, home: string): string | null =>
  firstLinkedComponent(
    root,
    (prefix) => {
      try {
        return lstatSync(prefix).isSymbolicLink();
      } catch {
        return false;
      }
    },
    process.platform,
    home,
  );
const canonical = async (p: string) => {
  const real = await realpath(p).catch(() => resolve(p));
  return process.platform === "win32" ? real.toLowerCase() : real;
};

interface Before {
  branch: string | null;
  head: string;
  status: string;
}

async function snapshot(cwd: string): Promise<Before> {
  return {
    branch: await currentBranch(cwd),
    head: await gitText(cwd, ["rev-parse", "--verify", "HEAD"]),
    status: (await git(cwd, ["status", "--porcelain=v1"])).stdout.toString("utf8"),
  };
}

async function verify(cwd: string, before: Before): Promise<string | null> {
  try {
    const top = await gitText(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
    if ((await canonical(top)) !== (await canonical(cwd)))
      return `git reports ${top} as the worktree top level, not ${cwd}`;
    const now = await snapshot(cwd);
    if (now.branch !== before.branch) return "branch changed during the move";
    if (now.head !== before.head) return "HEAD changed during the move";
    if (now.status !== before.status) return "working tree status changed during the move";
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * `workspace.move` (#172): move one managed worktree to another managed root.
 * The folder is renamed (or copied across volumes, never following links),
 * `git worktree repair` repoints git at it, and branch/HEAD/status are
 * verified before the source is dropped. Any failure puts the workspace back
 * where it was and throws, so the server's stored paths stay true.
 */
export async function moveWorkspace(
  cmd: Move,
  home: string,
  roots?: readonly string[],
  log?: (message: string) => void,
): Promise<Result> {
  const repo = resolve(cmd.repoPath);
  const from = resolve(cmd.from);
  const to = resolve(cmd.to);
  const list = worktreeRootsOf(home, roots);
  const fromRoot = managedRootOf(from, list);
  const toRoot = managedRootOf(to, list);
  if (!fromRoot || !toRoot)
    throw fail(`${from} to ${to}: both ends must be a managed workspace folder`);
  if ((await canonical(from)) === (await canonical(to))) throw fail(`${from} is already ${to}`);
  if (existsSync(to)) throw fail(`${to} already exists`);
  for (const root of [fromRoot, toRoot]) {
    const linked = linkedOf(root, home);
    if (linked) throw new CommandError("worktrees_linked", worktreeLinkMessage(linked));
  }
  const stat = await lstat(from).catch(() => undefined);
  if (!stat) throw fail(`${from} does not exist`);
  if (stat.isSymbolicLink()) throw fail(`${from} is a folder link, so it was left alone`);
  const info = await worktreeState(repo, from);
  if (info.state !== "registered" || info.locked)
    throw fail(`${from} is not a registered, unlocked worktree of this repository`);
  const before = await snapshot(from);
  await mkdir(dirname(to), { recursive: true });
  let copied = false;
  try {
    await rename(from, to);
  } catch (error) {
    if (errorCode(error) !== "EXDEV")
      throw fail(
        `could not move ${from} to ${to}: ${error instanceof Error ? error.message : String(error)}`,
      );
    try {
      await cp(from, to, { recursive: true, dereference: false, errorOnExist: true });
      copied = true;
      // A rename can't cross volumes, so this is a copy: say so instead of
      // pretending the folder moved in one step.
      log?.(`workspace ${from}: across volumes, copied to ${to}`);
    } catch (copyError) {
      await deleteTree(to).catch(() => undefined);
      throw fail(
        `could not copy ${from} to ${to}: ${copyError instanceof Error ? copyError.message : String(copyError)}`,
      );
    }
  }
  const repair = async (path: string) =>
    git(repo, ["worktree", "repair", path], { timeoutMs: 120_000 }).catch(() => undefined);
  await repair(to);
  const problem = await verify(to, before);
  if (problem) {
    // Put it back: off the destination (renamed back, or deleted copy), then
    // repair the original registration and check it again.
    try {
      if (copied) {
        await deleteTree(to);
      } else {
        await rename(to, from);
      }
    } catch {
      /* Both copies may exist; the error below says the workspace was not moved cleanly. */
    }
    await repair(from);
    throw fail(
      `moved workspace did not verify at ${to} (${problem}); ${copied ? "the copy was removed and " : "it was moved back so "}the original at ${from} is unchanged`,
    );
  }
  if (copied) await deleteTree(from).catch(() => undefined);
  return { cwd: to };
}
