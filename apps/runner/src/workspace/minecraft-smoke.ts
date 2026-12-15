import { createWriteStream, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CHECK_OUTPUT_LIMIT, type MinecraftSmokeConfig } from "@codeden/contracts";
import { childEnv } from "../process/env";
import type { ProcessSupervisor } from "../process/supervisor";
import { isAlive, killTreeAndOrphans, type ProcessLife, waitForExit } from "../process/tree";
import { isInside } from "../util/paths";

/** How long, after a kill, to wait for the server's exit before finishing anyway. */
const KILLED_GRACE_MS = 10_000;
/** How long the log stream may take to flush once the server is gone. */
const LOG_FLUSH_MS = 2_000;

export interface MinecraftSmokeOptions {
  supervisor: ProcessSupervisor;
  /** The session's folder: `cwd` and `logFile` are resolved against it. */
  cwd: string;
  config: MinecraftSmokeConfig;
  /** Kill the server after this long, overall. */
  timeoutMs: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
}

export interface MinecraftSmokeResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  output: string;
  truncated: boolean;
}

/** A failure before the server could even start, reported as a failed check. */
function failed(started: number, output: string): MinecraftSmokeResult {
  return {
    exitCode: 1,
    timedOut: false,
    cancelled: false,
    durationMs: Date.now() - started,
    output: output.slice(-CHECK_OUTPUT_LIMIT),
    truncated: output.length > CHECK_OUTPUT_LIMIT,
  };
}

/**
 * One Minecraft smoke check (§9 Project checks, #104): spawn the server argv through the
 * supervisor (so stop, timeouts and runner shutdown own it like any other process), stream its
 * output to the log file and the result tail, wait for the ready text, send it the stop
 * command on stdin and pass only when it exits 0. A server that never reports ready, exits
 * early, or ignores the stop command fails the check; in every path its whole process tree is
 * ended (orphans included), so no Java outlives the check.
 */
export async function runMinecraftSmoke(
  opts: MinecraftSmokeOptions,
): Promise<MinecraftSmokeResult> {
  const started = Date.now();
  const { config } = opts;
  const root = opts.cwd;
  const serverCwd = config.cwd ? join(root, config.cwd) : root;
  const logPath = join(root, config.logFile);
  if (!isInside(root, serverCwd) || !isInside(root, logPath)) {
    return failed(
      started,
      `minecraft smoke: cwd and logFile must stay inside the session folder (${root}); got cwd=${config.cwd ?? "."}, logFile=${config.logFile}\n`,
    );
  }
  if (!existsSync(serverCwd)) {
    return failed(started, `minecraft smoke: server folder ${serverCwd} does not exist\n`);
  }
  if (opts.signal?.aborted) {
    return {
      exitCode: null,
      timedOut: false,
      cancelled: true,
      durationMs: Date.now() - started,
      output: "",
      truncated: false,
    };
  }

  await mkdir(dirname(logPath), { recursive: true });
  const log = createWriteStream(logPath, { flags: "w" });
  log.on("error", () => undefined);

  let output = "";
  let total = 0;
  const append = (text: string) => {
    total += text.length;
    output = (output + text).slice(-CHECK_OUTPUT_LIMIT);
    log.write(text);
  };

  const [program, ...args] = config.command;
  const life: ProcessLife = { startedAt: Date.now() };
  const child = opts.supervisor.spawn(program as string, args, {
    cwd: serverCwd,
    env: { ...childEnv(), ...opts.env },
    stdio: ["pipe", "pipe", "pipe"],
    label: `minecraft smoke: ${config.command.join(" ")}`,
  });

  let scan = "";
  let ready = false;
  let spawnFailed = false;
  let timedOut = false;
  let cancelled = false;
  let stopTimedOut = false;
  let exitCode: number | null = null;
  let killing = false;

  let finish!: () => void;
  const done = new Promise<void>((resolveDone) => {
    finish = resolveDone;
  });
  let finished = false;
  const settle = () => {
    if (finished) return;
    finished = true;
    finish();
  };

  const timers: NodeJS.Timeout[] = [];
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(run, ms);
    timers.push(timer);
    return timer;
  };

  /** End the server's whole tree (itself, what it started, orphans too); never rejects. */
  const killTree = async () => {
    if (killing || child.pid === undefined) return;
    killing = true;
    await killTreeAndOrphans(child.pid, { ...life }).catch(() => undefined);
    // Not seen exiting yet: give the exit a bounded grace, then finish anyway, so the
    // session's check slot frees even if the exit is never seen.
    void waitForExit(child.pid, KILLED_GRACE_MS).then(() => settle());
  };

  append(
    `[codeden] minecraft smoke: starting "${config.command.join(" ")}" in ${serverCwd}\n` +
      `[codeden] minecraft smoke: log ${logPath}\n`,
  );
  child.stdin?.on("error", () => undefined);

  const onData = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    append(text);
    if (ready) return;
    // Keep a rolling tail long enough for the ready text split across chunks.
    scan = (scan + text).slice(-(config.readyText.length + 8_192));
    if (!scan.includes(config.readyText)) return;
    ready = true;
    append(
      `\n[codeden] minecraft smoke: saw "${config.readyText}"; sending "${config.stopCommand}"\n`,
    );
    child.stdin?.write(`${config.stopCommand}\n`);
    later(config.stopTimeoutSec * 1000, () => {
      stopTimedOut = true;
      append(
        `[codeden] minecraft smoke: server did not exit within ${config.stopTimeoutSec}s of "${config.stopCommand}"; killing it\n`,
      );
      void killTree();
    });
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);

  later(opts.timeoutMs, () => {
    timedOut = true;
    append(`[codeden] minecraft smoke: timed out after ${opts.timeoutMs} ms; killing the server\n`);
    void killTree();
  });
  const onAbort = () => {
    cancelled = true;
    append("[codeden] minecraft smoke: cancelled; killing the server\n");
    void killTree();
  };
  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });

  child.once("error", (error) => {
    spawnFailed = true;
    append(`[codeden] minecraft smoke: could not start the server: ${error.message}\n`);
    settle();
  });
  child.once("exit", (code) => {
    life.endedAt = Date.now();
    exitCode = code;
    settle();
  });
  child.once("close", (code) => {
    life.endedAt ??= Date.now();
    exitCode ??= code;
    settle();
  });

  await done;
  opts.signal?.removeEventListener("abort", onAbort);
  for (const timer of timers) clearTimeout(timer);

  // Whatever the server left running goes with it, awaited: a smoke check that passed by
  // leaving Java behind would be worse than none. A kill path already swept its tree, so it
  // sweeps again only when the server itself is somehow still alive.
  if (child.pid !== undefined && !(killing && !isAlive(child.pid))) {
    await killTreeAndOrphans(child.pid, { ...life }).catch(() => undefined);
    if (isAlive(child.pid)) {
      append("[codeden] minecraft smoke: WARNING the server process is still alive\n");
    }
  }

  const verdict = (code: number | null, note: string): MinecraftSmokeResult => {
    append(note);
    return {
      exitCode: code,
      timedOut,
      cancelled,
      durationMs: Date.now() - started,
      output,
      truncated: total > output.length,
    };
  };
  let result: MinecraftSmokeResult;
  if (cancelled) result = verdict(null, "");
  else if (timedOut) result = verdict(null, "");
  else if (spawnFailed) result = verdict(1, "");
  else if (stopTimedOut) result = verdict(1, "");
  else if (!ready) {
    result = verdict(
      1,
      `[codeden] minecraft smoke: server exited (code ${exitCode ?? "?"}) before reporting "${config.readyText}"\n`,
    );
  } else if (exitCode !== 0) {
    result = verdict(
      1,
      `[codeden] minecraft smoke: server exited with code ${exitCode ?? "?"} after "${config.stopCommand}"\n`,
    );
  } else {
    result = verdict(
      0,
      `[codeden] minecraft smoke: server ready and stopped cleanly; log filed at ${logPath}\n`,
    );
  }

  log.end();
  await Promise.race([
    new Promise<void>((resolveFlush) => {
      log.once("finish", resolveFlush);
      log.once("error", () => resolveFlush());
    }),
    new Promise<void>((resolveFlush) => setTimeout(resolveFlush, LOG_FLUSH_MS)),
  ]);
  return result;
}
