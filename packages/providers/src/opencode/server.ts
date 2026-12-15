import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { agentEnv } from "../util/agent-env";
import { killTree, type ResolvedCommand, spawnResolved } from "../util/exec";
import { OpenCodeClient } from "./client";
import { HIDDEN_ENV_VARS } from "./plugin";
import { layerConfig, substituteEnv } from "./project-config";

export { mergeConfig } from "./project-config";

/** How long `opencode serve` may take to print its URL. It usually takes 200-400 ms. */
export const OPENCODE_START_TIMEOUT_MS = 20_000;
/**
 * The one retry after a first start timeout: a busy computer can take several times as long
 * to print the URL, and that is no failure of the session. At least 1 s, so a short limit set
 * by a caller (tests) still gives the server a real second chance.
 */
export function slowStartTimeout(timeoutMs: number): number {
  return Math.max(timeoutMs * 3, 1_000);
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
  /** The retry after `startTimeoutMs` runs out (default `slowStartTimeout`). */
  slowStartTimeoutMs?: number;
  /** Timeout of each HTTP request (prompts return as soon as they are queued). */
  requestTimeoutMs?: number;
}

/**
 * One private `opencode serve --stdio` (§7.2). It listens on a random 127.0.0.1 port with a
 * per-process password, prints `{"url": ...}` on stdout, and exits when its stdin closes, so it
 * never outlives the runner, even when the runner is killed.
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
    child.stdin?.on("error", () => {});
    try {
      const timeoutMs = opts.startTimeoutMs ?? OPENCODE_START_TIMEOUT_MS;
      const url = await readUrl(
        child,
        timeoutMs,
        opts.slowStartTimeoutMs ?? slowStartTimeout(timeoutMs),
        opts.signal,
      );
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
    }
  }

  get exited(): boolean {
    return this.exitedFlag;
  }

  get pid(): number | undefined {
    return this.child.pid;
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
  close(): Promise<void> {
    if (this.exitedFlag) return Promise.resolve();
    return stop(this.child);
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

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(resolve, 5000).unref();
  });
  try {
    child.stdin?.end();
  } catch {
    // ignore
  }
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) killTree(child);
  }, 1500).unref();
  return exited;
}

function readUrl(
  child: ChildProcess,
  timeoutMs: number,
  retryTimeoutMs: number,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    let buffer = "";
    let attempts = 0;
    let timer: NodeJS.Timeout;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onStderr);
      child.off("error", onError);
      child.off("exit", onExit);
    };
    const done = (error?: Error, url?: string) => {
      cleanup();
      if (error) reject(error);
      else resolve(url as string);
    };
    const onAbort = () => done(new Error("Aborted while starting OpenCode"));
    const onStderr = (d: string) => {
      stderr = (stderr + d).slice(-2000);
    };
    const onError = (error: Error) => done(new Error(`Could not start opencode: ${error.message}`));
    const onExit = (code: number | null) =>
      done(
        new Error(
          `opencode serve exited during start-up (code ${code ?? "unknown"})${tail(stderr)}`,
        ),
      );
    const onData = (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const url = (JSON.parse(line) as { url?: unknown }).url;
          if (
            typeof url === "string" &&
            /^http:\/\/127\.0\.0\.1:\d+$/.test(url.replace(/\/$/, ""))
          ) {
            done(undefined, url.replace(/\/$/, ""));
            return;
          }
        } catch {
          // Not the URL line; keep waiting.
        }
      }
    };
    // The first limit, then one retry with the longer one: a busy computer is no failure.
    const arm = () => {
      const limit = attempts === 0 ? timeoutMs : retryTimeoutMs;
      attempts++;
      timer = setTimeout(() => {
        if (attempts === 1) {
          arm();
          return;
        }
        done(
          new Error(
            `opencode serve did not start within ${timeoutMs}ms, then ${retryTimeoutMs}ms${tail(stderr)}`,
          ),
        );
      }, limit);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    child.stdout?.setEncoding("utf8").on("data", onData);
    child.stderr?.setEncoding("utf8").on("data", onStderr);
    child.once("error", onError);
    child.once("exit", onExit);
    arm();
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
