import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { availableParallelism } from "node:os";
import { createInterface } from "node:readline";
import { adaptiveStartBudgetMs, StartLatencyWindow, startTimeoutDetail } from "@codeden/contracts";
import { agentEnv } from "../util/agent-env";
import type { AgentProcesses } from "../util/agent-process";
import { killTree, type ResolvedCommand, spawnResolved } from "../util/exec";
import { OpenCodeClient } from "./client";
import { HIDDEN_ENV_VARS } from "./plugin";
import { layerConfig, substituteEnv } from "./project-config";

export { mergeConfig } from "./project-config";

/**
 * The floor of the serve-ready first window: how long `opencode serve` may take to print
 * its URL before the retry window begins. It usually takes 200-400 ms; under load the
 * adaptive budget (`adaptiveServeStartWindowsMs`) grows it, never shrinks it below this.
 */
export const OPENCODE_START_TIMEOUT_MS = 20_000;
/**
 * How much longer the start waits after the first limit ran out, once. An overloaded machine
 * can take a minute to start the server, and a start that is merely slow must not fail the
 * session: the same process is given more time, never a second one.
 */
export const OPENCODE_START_RETRY_TIMEOUT_MS = 60_000;

/** Recent successful serve-ready durations in this process: the load signal for the next budget. */
const serveLatencies = new StartLatencyWindow();
/** Serve starts currently in flight in this process. */
let activeServeStarts = 0;

/**
 * The two serve-ready windows when the caller sets none (#114): the first grows with the
 * recent measured ready latency, the starts already in flight and a small core count; the
 * retry window is half as long again. The floors are the old fixed walls, so this only ever
 * gives a loaded machine more room — it never fails a start the old limits would have passed.
 */
export function adaptiveServeStartWindowsMs(
  input: { cores?: number; recentP95Ms?: number; activeStarts?: number } = {},
): { firstMs: number; retryMs: number; totalMs: number } {
  const firstMs = adaptiveStartBudgetMs({
    floorMs: OPENCODE_START_TIMEOUT_MS,
    capMs: 90_000,
    measuredP95Ms: input.recentP95Ms,
    activeStarts: input.activeStarts ?? activeServeStarts,
    cores: input.cores ?? availableParallelism(),
  });
  const retryMs = Math.min(120_000, Math.max(30_000, Math.round(firstMs * 1.5)));
  return { firstMs, retryMs, totalMs: firstMs + retryMs };
}

/** One serve-ready attempt beginning (the first window ran out; the retry window starts). */
export interface OpenCodeStartAttempt {
  step: "serve-ready";
  elapsedMs: number;
  budgetMs: number;
  attempt: number;
  maxAttempts: number;
}

export interface OpenCodeServerOptions {
  /** The server's working directory (sessions still name their own directory). */
  cwd: string;
  /** Extra environment for the server and the agent's commands. */
  env?: Record<string, string>;
  /** Inline config (`OPENCODE_CONFIG_CONTENT`), layered over the user's own config. */
  config?: Record<string, unknown>;
  /**
   * The project's own config (`readProjectConfig`), layered under the user's inline config and
   * CodeDen's (`layerConfig`), with `{env:…}` filled in from the server's environment.
   */
  projectConfig?: Record<string, unknown>;
  /** Aborting stops the server at any point, including start-up. */
  signal?: AbortSignal;
  startTimeoutMs?: number;
  /** One longer wait after `startTimeoutMs` ran out (0 turns it off). */
  startRetryTimeoutMs?: number;
  /**
   * Set either timeout explicitly for the old fixed two windows; sets neither and the
   * windows come from `adaptiveServeStartWindowsMs` (measured latency, in-flight starts,
   * cores). Called when the retry window begins, with step/elapsed/budget/attempt.
   */
  onStartAttempt?: (attempt: OpenCodeStartAttempt) => void;
  /** Timeout of each HTTP request (prompts return as soon as they are queued). */
  requestTimeoutMs?: number;
  /** Where the process is followed from its start. */
  processes?: AgentProcesses | undefined;
}

/**
 * One `opencode serve --stdio` (§7.2), shared by the sessions of a runner whose start settings
 * match (`OpenCodeServerPool`). It listens on a random 127.0.0.1 port with a per-process
 * password, prints `{"url": ...}` on stdout, and exits when its stdin closes, so it never
 * outlives the runner, even when the runner is killed.
 */
export class OpenCodeServer {
  private exitedFlag = false;
  private stderrTail = "";
  private readonly exitListeners = new Set<(code: number | null, stderrTail: string) => void>();

  private constructor(
    private readonly child: ChildProcess,
    readonly url: string,
    readonly client: OpenCodeClient,
  ) {
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-4000);
    });
    child.on("exit", (code) => this.handleExit(code));
    child.on("error", (error) => {
      this.stderrTail += `\n${error.message}`;
      this.handleExit(null);
    });
  }

  /** The server process's id. */
  get pid(): number | undefined {
    return this.child.pid;
  }

  /** Spawn the server and wait for its URL. Rejects (and stops the process) on failure. */
  static async start(exe: ResolvedCommand, opts: OpenCodeServerOptions): Promise<OpenCodeServer> {
    const password = randomBytes(24).toString("base64url");
    const child = spawnResolved(
      exe,
      ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"],
      {
        cwd: opts.cwd,
        env: openCodeServerEnv(
          process.env,
          opts.env,
          password,
          opts.config ?? {},
          opts.projectConfig,
        ),
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    opts.processes?.watch(child);
    child.stdin?.on("error", () => {});
    const began = Date.now();
    const explicit = opts.startTimeoutMs !== undefined || opts.startRetryTimeoutMs !== undefined;
    const windows = explicit
      ? {
          firstMs: opts.startTimeoutMs ?? OPENCODE_START_TIMEOUT_MS,
          retryMs: opts.startRetryTimeoutMs ?? OPENCODE_START_RETRY_TIMEOUT_MS,
        }
      : adaptiveServeStartWindowsMs({ recentP95Ms: serveLatencies.p95() });
    activeServeStarts++;
    try {
      const url = await readUrl(child, windows.firstMs, windows.retryMs, opts.signal, (attempt) =>
        opts.onStartAttempt?.({ ...attempt, budgetMs: windows.firstMs + windows.retryMs }),
      );
      serveLatencies.push(Date.now() - began);
      const server = new OpenCodeServer(
        child,
        url,
        new OpenCodeClient(url, password, opts.requestTimeoutMs),
      );
      opts.signal?.addEventListener("abort", () => void server.close(), { once: true });
      return server;
    } catch (error) {
      stop(child);
      throw error;
    } finally {
      activeServeStarts--;
    }
  }

  get exited(): boolean {
    return this.exitedFlag;
  }

  /** Called once when the process exits (crash or `close()`). Returns unsubscribe. */
  onExit(listener: (code: number | null, stderrTail: string) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  /**
   * Stop the server: close stdin (it exits within ~50 ms), then kill the process tree (the
   * user's MCP servers run as its children) if it lingers. Resolves once it has exited.
   */
  close(killAfterMs?: number): Promise<void> {
    if (this.exitedFlag) return Promise.resolve();
    return stop(this.child, killAfterMs);
  }

  private handleExit(code: number | null): void {
    if (this.exitedFlag) return;
    this.exitedFlag = true;
    for (const listener of this.exitListeners) {
      try {
        listener(code, this.stderrTail);
      } catch {
        // One failing listener must not stop the others.
      }
    }
  }
}

function stop(child: ChildProcess, killAfterMs = 1_500): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(resolve, killAfterMs + 3_500).unref();
  });
  try {
    child.stdin?.end();
  } catch {
    // ignore
  }
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) killTree(child);
  }, killAfterMs).unref();
  return exited;
}

/**
 * Wait for the server's URL line, giving up after `timeoutMs` and then, once, after
 * `retryTimeoutMs` more on the same process: a slow start gets a longer limit instead of
 * failing the session, while a server that never answers still fails after both. The final
 * failure names the step, elapsed, budget and attempt (and that no retry is left).
 */
function readUrl(
  child: ChildProcess,
  timeoutMs: number,
  retryTimeoutMs: number,
  signal?: AbortSignal,
  onRetry?: (attempt: Omit<OpenCodeStartAttempt, "budgetMs">) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    let timer: NodeJS.Timeout | undefined;
    const began = Date.now();
    const maxAttempts = retryTimeoutMs > 0 ? 2 : 1;
    let retried = retryTimeoutMs <= 0;
    const lines = child.stdout ? createInterface({ input: child.stdout }) : undefined;
    const done = (error?: Error, url?: string) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      lines?.removeAllListeners("line");
      if (error) reject(error);
      else resolve(url as string);
    };
    const onAbort = () => done(new Error("Aborted while starting OpenCode"));
    const wait = (ms: number) => {
      timer = setTimeout(() => {
        if (!retried) {
          retried = true;
          onRetry?.({
            step: "serve-ready",
            elapsedMs: Date.now() - began,
            attempt: 2,
            maxAttempts,
          });
          wait(retryTimeoutMs);
          return;
        }
        const detail = startTimeoutDetail({
          step: "serve-ready",
          elapsedMs: Date.now() - began,
          budgetMs: timeoutMs + retryTimeoutMs,
          attempt: maxAttempts,
          maxAttempts,
        });
        done(
          new Error(
            `opencode serve did not start within ${timeoutMs}ms, then ${retryTimeoutMs}ms more (${detail}; retry=exhausted, start the session again)${tail(stderr)}`,
          ),
        );
      }, ms);
    };
    wait(timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      stderr = (stderr + d).slice(-2000);
    });
    child.once("error", (error) => done(new Error(`Could not start opencode: ${error.message}`)));
    child.once("exit", (code) =>
      done(
        new Error(
          `opencode serve exited during start-up (code ${code ?? "unknown"})${tail(stderr)}`,
        ),
      ),
    );
    lines?.on("line", (line) => {
      try {
        const url = (JSON.parse(line) as { url?: unknown }).url;
        if (typeof url === "string" && /^http:\/\/127\.0\.0\.1:\d+$/.test(url.replace(/\/$/, ""))) {
          done(undefined, url.replace(/\/$/, ""));
        }
      } catch {
        // Not the URL line; keep waiting.
      }
    });
  });
}

const tail = (stderr: string) => (stderr.trim() ? `: ${stderr.trim().slice(-500)}` : "");

/**
 * The server's environment: the runner's without CodeDen's own variables (`agentEnv`), the
 * session's extras, the password and the inline config. `ELECTRON_RUN_AS_NODE` and any
 * inherited OpenCode secrets are dropped (Windows env names are case-insensitive, so matching
 * ignores case). A user's own `OPENCODE_CONFIG_CONTENT` is kept underneath CodeDen's, and the
 * project's config (`projectConfig`) underneath both (`layerConfig`). Its `{env:…}` values come
 * from the server's environment, which never holds CodeDen's own variables (`agentEnv`).
 */
export function openCodeServerEnv(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string> | undefined,
  password: string,
  config: Record<string, unknown>,
  projectConfig?: Record<string, unknown>,
): NodeJS.ProcessEnv {
  const drop = new Set(["ELECTRON_RUN_AS_NODE", ...HIDDEN_ENV_VARS]);
  const env: NodeJS.ProcessEnv = {};
  let userConfig: string | undefined;
  for (const [key, value] of Object.entries(agentEnv(extra, base))) {
    const upper = key.toUpperCase();
    if (upper === "OPENCODE_CONFIG_CONTENT") userConfig = value;
    if (!drop.has(upper)) env[key] = value;
  }
  const project = projectConfig ? substituteEnv(projectConfig, env) : undefined;
  env.OPENCODE_PASSWORD = password;
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(
    layerConfig(project, parseConfig(userConfig), config),
  );
  return env;
}

function parseConfig(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
