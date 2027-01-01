import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { RunnerLock } from "@codeden/contracts";
import { ownNodeEnv } from "@codeden/providers";
import { orWhileLocked } from "../json-file-retry";
import { isProcessAlive, readLiveRunnerLock } from "./lock";

/** How to start the runner process. */
export interface RunnerLaunchConfig {
  command: string;
  args: string[];
  /** Extra environment for the runner. */
  env?: Record<string, string>;
}

/**
 * How long to wait for a spawned runner. A runner that is still alive is never killed for being
 * slow (antivirus scans, a cold disk and a loaded machine can each take longer than a minute);
 * only `timeoutMs`, a generous upper bound for a runner that hangs, ends the wait.
 */
export interface RunnerStartTimeouts {
  /** After this long the start counts as slow: logged once, and the wait goes on. Default 20 s. */
  slowAfterMs?: number;
  /** Give up, stop the runner and report it as hung. Default 5 minutes. */
  timeoutMs?: number;
}

export const DEFAULT_RUNNER_SLOW_AFTER_MS = 20_000;
export const DEFAULT_RUNNER_START_TIMEOUT_MS = 5 * 60_000;

/** Where the running server code lives, which decides how the runner is found. */
export type RunnerBundleOrigin = "package" | "desktop" | "checkout" | "unknown";

/** A packaged desktop app: `<...>/Resources/app/dist` (macOS) or `<...>/resources/app/dist`. */
const DESKTOP_DIST = /[\\/](?:Resources|resources)[\\/]app[\\/]dist$/;

/**
 * The nearest folder above `here` with pnpm's workspace marker, when this is a checkout.
 * Never crossed into an installed package: `node_modules` is checked first by the caller.
 */
function workspaceRoot(here: string): string | undefined {
  let dir = resolve(here);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Which build the server code runs from: an installed npm package (any path with a
 * `node_modules` segment, which must never be read as a checkout), a packaged desktop app, a
 * development checkout (a workspace above it), or something else.
 */
export function runnerBundleOrigin(here = import.meta.dirname): RunnerBundleOrigin {
  const dir = resolve(here);
  if (dir.split(sep).includes("node_modules")) return "package";
  if (DESKTOP_DIST.test(dir)) return "desktop";
  if (workspaceRoot(dir)) return "checkout";
  return "unknown";
}

/**
 * Why no runner can be launched from `here`, naming the build and what to do about it.
 */
export function runnerLaunchProblem(here = import.meta.dirname): string {
  switch (runnerBundleOrigin(here)) {
    case "package":
      return "the installed codeden package has no runner bundle (runner.js next to the server code): reinstall it";
    case "desktop":
      return "the CodeDen desktop app has no runner bundle (runner.js next to the server code): reinstall the app";
    case "checkout":
      return "the checkout has no runner bundle: run `pnpm build`, or start the runner with `codeden`";
    default:
      return "no runner bundle (runner.js) was found next to the server code";
  }
}

/**
 * Work out how to launch the runner when the caller didn't say:
 * - a bundle ships `runner.js` next to the server code (npm package, desktop app, built CLI);
 * - in a development checkout, run `apps/runner/src/main.ts` through tsx.
 *
 * The source fallback only applies in a checkout: an installed package or a packaged desktop
 * app must use its own bundle, so a missing one is reported (`runnerLaunchProblem`) instead of
 * resolving some unrelated path outside the install.
 */
export function defaultRunnerLaunch(
  extraArgs: string[] = [],
  here = import.meta.dirname,
): RunnerLaunchConfig | undefined {
  const bundled = resolve(here, "runner.js");
  if (existsSync(bundled)) return { command: process.execPath, args: [bundled, ...extraArgs] };
  const root = runnerBundleOrigin(here) === "checkout" ? workspaceRoot(here) : undefined;
  const source = root ? resolve(root, "apps", "runner", "src", "main.ts") : undefined;
  if (source && existsSync(source)) {
    const tsx = import.meta.resolve("tsx");
    return { command: process.execPath, args: ["--import", tsx, source, ...extraArgs] };
  }
  return undefined;
}

const runnerLogPath = (home: string) => join(home, "logs", "runner.log");

function spawnRunnerChild(config: RunnerLaunchConfig, home: string): ChildProcess {
  mkdirSync(join(home, "logs"), { recursive: true });
  const log = openSync(runnerLogPath(home), "a");
  // A test (`--fake`) runner watches this pid and exits with it; see the runner's main.
  const env = {
    ...process.env,
    ...config.env,
    CODEDEN_HOME: home,
    CODEDEN_PARENT_PID: String(process.pid),
  };
  try {
    const child = spawn(config.command, [...config.args, "--home", home], {
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
      cwd: home,
      // In the desktop app `process.execPath` is the Electron binary: run it as Node.js (§17).
      env: config.command === process.execPath ? ownNodeEnv(env) : env,
    });
    // A failed spawn (missing command) is reported through `exit` below, never thrown later.
    child.on("error", () => undefined);
    child.unref();
    return child;
  } finally {
    closeSync(log); // the child has its own handle
  }
}

/**
 * Start the runner as a detached process that outlives the server (§4.2).
 * Output goes to `<home>/logs/runner.log`.
 */
export function spawnRunner(config: RunnerLaunchConfig, home: string): number | undefined {
  return spawnRunnerChild(config, home).pid;
}

/** The end of what the runner wrote to its log since `offset`: the last lines, at most 2 KB. */
export function runnerLogTail(home: string, offset = 0, maxBytes = 2048): string {
  const file = runnerLogPath(home);
  try {
    const size = statSync(file).size;
    const start = Math.max(offset, size - maxBytes);
    if (size <= start) return "";
    const buffer = Buffer.alloc(size - start);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buffer, 0, buffer.length, start);
    } finally {
      closeSync(fd);
    }
    const lines = buffer.toString("utf8").split(/\r?\n/);
    if (start > offset) lines.shift(); // a partial first line
    return lines
      .filter((line) => line.trim() !== "")
      .slice(-15)
      .join("\n");
  } catch {
    return "";
  }
}

function logSize(home: string): number {
  try {
    return statSync(runnerLogPath(home)).size;
  } catch {
    return 0;
  }
}

/** True when `lock` belongs to the runner we spawned (or, without a pid, is not the stale one). */
function isFreshLock(
  lock: RunnerLock,
  spawnedPid: number | undefined,
  stale?: RunnerLock,
): boolean {
  if (spawnedPid !== undefined) return lock.pid === spawnedPid;
  return !stale || lock.pid !== stale.pid || lock.startedAt !== stale.startedAt;
}

const withTail = (message: string, tail: string) =>
  tail ? `${message}. The end of logs/runner.log:\n${tail}` : `${message} (see logs/runner.log)`;

/**
 * Spawn a runner and wait for the lock file it writes. Only the lock of the runner just
 * spawned is accepted: a stale lock whose pid happens to be alive would otherwise be returned
 * at once, fail to connect, and the retry would spawn a second runner that is never stopped.
 *
 * A runner that exits before writing its lock fails at once, with the end of its log. One that
 * is alive but slow is waited for (`onSlow` is called once after `slowAfterMs`); only after
 * `timeoutMs` is it stopped, so the caller never starts a second runner beside a slow one.
 */
export async function startRunnerProcess(opts: {
  launch: RunnerLaunchConfig;
  home: string;
  lockFile: string;
  stale?: RunnerLock;
  timeouts?: RunnerStartTimeouts;
  /** Stop waiting (the client stopped); the runner keeps starting and is attached to later. */
  signal?: AbortSignal;
  onSlow?: (info: { pid: number | undefined; elapsedMs: number }) => void;
}): Promise<RunnerLock> {
  const slowAfterMs = opts.timeouts?.slowAfterMs ?? DEFAULT_RUNNER_SLOW_AFTER_MS;
  const timeoutMs = opts.timeouts?.timeoutMs ?? DEFAULT_RUNNER_START_TIMEOUT_MS;
  const offset = logSize(opts.home);
  const child = spawnRunnerChild(opts.launch, opts.home);
  const pid = child.pid;
  let exitCode: number | string | null | undefined;
  const exitEvent = new Promise<void>((resolve) => {
    child.once("exit", (code, signal) => {
      exitCode = code ?? signal ?? null;
      resolve();
    });
  });
  const started = Date.now();
  let slowReported = false;
  for (;;) {
    await new Promise((r) => setTimeout(r, 100));
    opts.signal?.throwIfAborted();
    const lock = orWhileLocked(() => readLiveRunnerLock(opts.lockFile));
    if (lock && isFreshLock(lock, pid, opts.stale)) return lock;
    const exited = pid === undefined || exitCode !== undefined || !isProcessAlive(pid);
    if (exited) {
      // A busy machine can report the process gone before its `exit` event arrives: wait for
      // the event a moment, so the message says how the runner ended.
      if (pid !== undefined && exitCode === undefined) {
        await Promise.race([exitEvent, new Promise((r) => setTimeout(r, 1_000).unref())]);
      }
      const how = exitCode === undefined || exitCode === null ? "" : ` (exit ${exitCode})`;
      const what = pid === undefined ? "The runner process could not be started" : "";
      throw new Error(
        withTail(
          what || `The runner exited during start-up${how}`,
          runnerLogTail(opts.home, offset),
        ),
      );
    }
    const elapsedMs = Date.now() - started;
    if (!slowReported && elapsedMs >= slowAfterMs) {
      slowReported = true;
      opts.onSlow?.({ pid, elapsedMs });
    }
    if (elapsedMs >= timeoutMs) break;
  }
  try {
    if (pid !== undefined) process.kill(pid);
  } catch {
    // already gone
  }
  const seconds = Math.round(timeoutMs / 1000);
  throw new Error(
    withTail(`The runner did not start within ${seconds} s`, runnerLogTail(opts.home, offset)),
  );
}
