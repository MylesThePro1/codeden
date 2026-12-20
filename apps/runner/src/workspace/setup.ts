import { type InstallCacheConfig, type RunnerEvent, SETUP_TAIL_LIMIT } from "@codeden/contracts";
import type { ProcessSupervisor } from "../process/supervisor";
import { type CachedInstallResult, cachedInstall } from "./install-cache";
import type { CopyOps } from "./install-copy";

export interface SetupStep {
  command: string;
  exitCode: number | null;
  ok: boolean;
  /** The end of a failed command's output, for telling the agent why setup failed. */
  outputTail?: string;
}

/** Install-cache controls for a setup run; `dir` is resolved for the workspace. */
export interface SetupInstallCache {
  dir: string;
  config: InstallCacheConfig;
  pnpmVersion: () => Promise<string | null>;
  /** Tests replace the copy primitives and the validation install. */
  copyOps?: CopyOps;
  validate?: (cwd: string) => Promise<{ ok: boolean; output: string }>;
}

export interface RunSetupOptions {
  sessionId: string;
  cwd: string;
  commands: string[];
  supervisor: ProcessSupervisor;
  emit: (event: RunnerEvent) => void;
  /** Per-command timeout. Default 30 minutes. */
  timeoutMs?: number;
  /** Flush buffered output at least this often. Default 250ms. */
  flushMs?: number;
  /** Extra environment for each command (shared build caches, #100). */
  env?: Record<string, string>;
  /** Reuse installed node_modules between worktrees instead of reinstalling them. */
  installCache?: SetupInstallCache;
}

/** Max output journaled per command; the rest is dropped with a notice. */
const MAX_OUTPUT = 1024 * 1024;
const FLUSH_BYTES = 16 * 1024;

/**
 * Run setup commands in order in a worktree, streaming output as `workspace.setup` events
 * (batched, capped per command). Stops at the first failing command, whose output tail is
 * kept on its step. A plain `pnpm install` may be served from the install cache, validated
 * before it stands in for a real install.
 */
export async function runSetup(opts: RunSetupOptions): Promise<SetupStep[]> {
  const steps: SetupStep[] = [];
  for (const command of opts.commands) {
    const { sessionId, emit } = opts;
    emit({ kind: "workspace.setup", sessionId, status: "running", command });
    const started = Date.now();
    const attempt = await tryCache(opts, command);
    if (attempt?.hit) {
      emit({ kind: "workspace.setup", sessionId, status: "succeeded", command });
      steps.push(attempt.step);
      continue;
    }
    let buffer = "";
    let total = 0;
    let truncated = false;
    // The end of the output, kept even past the journal cap: errors usually come last.
    let tail = "";
    const flush = () => {
      if (!buffer) return;
      emit({ kind: "workspace.setup", sessionId, status: "running", command, output: buffer });
      buffer = "";
    };
    const timer = setInterval(flush, opts.flushMs ?? 250);
    const result = await opts.supervisor.runShell(command, {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      label: `setup: ${command}`,
      ...(opts.env ? { env: opts.env } : {}),
      onOutput: (chunk) => {
        tail = (tail + chunk).slice(-SETUP_TAIL_LIMIT);
        if (truncated) return;
        if (total + chunk.length > MAX_OUTPUT) {
          buffer += `${chunk.slice(0, MAX_OUTPUT - total)}\n[output truncated]\n`;
          truncated = true;
        } else {
          buffer += chunk;
        }
        total += chunk.length;
        if (buffer.length >= FLUSH_BYTES) flush();
      },
    });
    clearInterval(timer);
    flush();
    const ok = result.exitCode === 0 && !result.timedOut;
    if (ok && attempt && !attempt.hit) await attempt.save(Date.now() - started);
    emit({
      kind: "workspace.setup",
      sessionId,
      status: ok ? "succeeded" : "failed",
      command,
      ...(result.timedOut ? { output: "[timed out]" } : {}),
    });
    const outputTail = (result.timedOut ? `${tail}\n[timed out]` : tail)
      .trim()
      .slice(-SETUP_TAIL_LIMIT);
    steps.push({
      command,
      exitCode: result.exitCode,
      ok,
      ...(!ok && outputTail ? { outputTail } : {}),
    });
    if (!ok) break;
  }
  return steps;
}

/** The cache attempt for one command; any error is a miss, never a failed setup. */
async function tryCache(
  opts: RunSetupOptions,
  command: string,
): Promise<CachedInstallResult | null> {
  const cache = opts.installCache;
  if (!cache) return null;
  return cachedInstall({
    command,
    cwd: opts.cwd,
    dir: cache.dir,
    config: cache.config,
    supervisor: opts.supervisor,
    ...(opts.env ? { env: opts.env } : {}),
    emit: (line) =>
      opts.emit({
        kind: "workspace.setup",
        sessionId: opts.sessionId,
        status: "running",
        command,
        output: `${line}\n`,
      }),
    pnpmVersion: cache.pnpmVersion,
    ...(cache.copyOps ? { copyOps: cache.copyOps } : {}),
    ...(cache.validate ? { validate: cache.validate } : {}),
  }).catch(() => null);
}
