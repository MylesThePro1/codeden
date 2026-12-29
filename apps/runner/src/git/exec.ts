import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { GitCredential } from "@codeden/contracts";
import { CommandError } from "../errors";
import { childEnv } from "../process/env";
import { killTree } from "../process/tree";
import { credentialArgs, credentialEnv, scrubCredential } from "./credentials";

export interface GitOptions {
  /** Extra environment (e.g. `GIT_INDEX_FILE`). */
  env?: Record<string, string>;
  /** Written to stdin. */
  input?: string | Buffer;
  /** Default 60s. */
  timeoutMs?: number;
  /** Exit codes that are not errors (e.g. `[0, 1]` for `diff --quiet`). */
  okCodes?: number[];
  /** A brokered credential for this git process only (`./credentials`). */
  credential?: GitCredential;
}

export interface GitResult {
  stdout: Buffer;
  stderr: string;
  code: number;
}

/** One git call's default budget. */
export const GIT_TIMEOUT_MS = 60_000;
/**
 * How much longer a timed-out read-only git call waits on its one retry (#175). A machine at
 * full load (many sessions) can starve even a metadata read like `rev-parse` past the first
 * budget; failing a worktree removal on that burns its bounded retries for nothing. The load
 * that caused the first timeout is still there, so the retry gets three times as long. The
 * load-driven budgets of the #114 follow-up are not in this tree; when they land, this retry
 * should take its budget from them instead of this local factor.
 */
export const GIT_READ_RETRY_FACTOR = 3;

/**
 * Subcommands that only read, so running one again after a timeout is safe. The metadata reads
 * of the recovery, removal, checkpoint and status paths. Anything that writes (`worktree
 * remove`, `update-ref`, `checkout-index`, `add`, ...) is never retried: a timeout may have
 * left a partial change behind, and the caller's own idempotent retry owns that.
 */
const READ_ONLY = new Set([
  "rev-parse",
  "rev-list",
  "ls-files",
  "ls-tree",
  "status",
  "log",
  "show-ref",
  "for-each-ref",
  "symbolic-ref",
  "cat-file",
  "merge-base",
  "describe",
  "name-rev",
]);

/** Whether `git <args>` only reads (`worktree list` and `stash list` too, not their writes). */
function isReadOnly(args: string[]): boolean {
  const [sub, second] = args;
  if (sub === "worktree" || sub === "stash") return second === "list";
  return sub !== undefined && READ_ONLY.has(sub);
}

/** The error for a working directory that no longer exists (instead of `spawn git ENOENT`). */
export function cwdMissing(cwd: string): CommandError {
  return new CommandError("cwd_missing", `${cwd} does not exist on this runner`);
}

/**
 * The error for a git command run outside any repository, such as in a session that runs in
 * place in a project folder without git, instead of `git_failed`.
 */
export function notARepo(cwd: string): CommandError {
  return new CommandError("not_a_repo", `${cwd} is not a git repository`);
}

/** Git's own message for a folder outside any repository (`LC_ALL=C` keeps it in English). */
const NOT_A_REPO = /^fatal: not a git repository/m;

/** `git <subcommand>` for an error, with the second word for `worktree remove` and the like. */
function commandName(args: string[]): string {
  const [sub, second] = args;
  return (sub === "worktree" || sub === "stash") && second ? `${sub} ${second}` : (sub ?? "git");
}

/** The timeout error: names the subcommand and the budget it used (and that it was a retry). */
function timeoutError(args: string[], timeoutMs: number, retried: boolean): CommandError {
  const budget = timeoutMs >= 1_000 ? `${Math.round(timeoutMs / 1_000)} s` : `${timeoutMs} ms`;
  const retry = retried ? " (one retry with an extended budget)" : "";
  return new CommandError(
    "git_timeout",
    `git ${commandName(args)} timed out after ${budget}${retry}`,
  );
}

/**
 * Run `git` non-interactively: no terminal prompts, no credential manager windows, no pager,
 * no editor, stable output. Throws `CommandError("git_failed")` with stderr for unexpected
 * exit codes, `not_a_repo` when `cwd` isn't in a git repository, and `cwd_missing` when `cwd`
 * doesn't exist. A brokered `credential` is never in an error message.
 *
 * A read-only call that times out is retried once with a longer budget (#175); a writing one
 * is not.
 */
export async function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<GitResult> {
  if (!existsSync(cwd)) throw cwdMissing(cwd);
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS;
  try {
    return await gitAttempt(cwd, args, opts, timeoutMs, false);
  } catch (error) {
    if (!(error instanceof CommandError) || error.code !== "git_timeout") throw error;
    if (!isReadOnly(args)) throw error;
    return gitAttempt(cwd, args, opts, timeoutMs * GIT_READ_RETRY_FACTOR, true);
  }
}

/** One git process with one budget; resolves on its exit or rejects on its timeout. */
function gitAttempt(
  cwd: string,
  args: string[],
  opts: GitOptions,
  timeoutMs: number,
  retried: boolean,
): Promise<GitResult> {
  const scrub = (text: string) => scrubCredential(text, opts.credential);
  const auth = opts.credential ? credentialArgs(opts.credential) : [];
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-c", "core.quotepath=off", ...auth, ...args], {
      cwd,
      windowsHide: true,
      env: childEnv({
        GIT_TERMINAL_PROMPT: "0",
        // Git Credential Manager: fail instead of opening a sign-in window (a background fetch).
        GCM_INTERACTIVE: "never",
        GIT_PAGER: "cat",
        GIT_EDITOR: "true",
        LC_ALL: "C",
        ...opts.env,
        ...(opts.credential ? credentialEnv(opts.credential) : {}),
      }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    /** The tree kill, once the timeout starts it: the rejection waits for it (#175). */
    let killed: Promise<void> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killed = killTree(child.pid, 200);
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.stdin.on("error", () => undefined);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new CommandError("git_unavailable", `Could not run git: ${scrub(error.message)}`));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      const stderr = scrub(Buffer.concat(err).toString("utf8").trim());
      const exit = code ?? -1;
      if (timedOut) {
        const error = timeoutError(args, timeoutMs, retried);
        // The git process is gone, but what it started may still be dying: finish the kill
        // first so a retry can't pile another git onto leftover processes.
        if (killed)
          void killed.then(
            () => reject(error),
            () => reject(error),
          );
        else reject(error);
      } else if (exit === 128 && NOT_A_REPO.test(stderr)) {
        reject(notARepo(cwd));
      } else if (!(opts.okCodes ?? [0]).includes(exit)) {
        reject(
          new CommandError(
            "git_failed",
            `git ${args[0]} failed (${exit}): ${stderr || "no output"}`,
          ),
        );
      } else {
        resolve({ stdout: Buffer.concat(out), stderr, code: exit });
      }
    });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/** `git ...` and return trimmed stdout as text. */
export async function gitText(cwd: string, args: string[], opts?: GitOptions): Promise<string> {
  return (await git(cwd, args, opts)).stdout.toString("utf8").trim();
}

/** `git ...` returning true on exit 0, false on any failure. */
export async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  try {
    await git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

/** True when `cwd` is inside a git work tree. */
export function isWorkTree(cwd: string): Promise<boolean> {
  return gitOk(cwd, ["rev-parse", "--is-inside-work-tree"]);
}

/** Split NUL-separated output, dropping the trailing empty field. */
export function splitNul(buf: Buffer | string): string[] {
  const parts = buf.toString().split("\0");
  if (parts.at(-1) === "") parts.pop();
  return parts;
}
