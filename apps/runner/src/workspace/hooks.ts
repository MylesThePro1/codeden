import { existsSync } from "node:fs";
import {
  HOOK_OUTPUT_LIMIT,
  hookMatches,
  hookTimeoutMs,
  type ProjectHook,
  type RunnerCommandOf,
  type RunnerCommandResult,
  trimHookOutput,
} from "@codeden/contracts";
import type { PreToolGate } from "@codeden/providers";
import { CommandError } from "../errors";
import { cwdMissing } from "../git/exec";
import type { ProcessSupervisor } from "../process/supervisor";

/**
 * A session's project hooks (§9.1), run one at a time per session at the server's request:
 * `hook.run` runs a command in the session's folder and answers with how it ended and the end
 * of its output; `hook.cancel` (and `session.stop`) kills it. A hook ends when its own process
 * exits, taking what it left running in the background with it (`RunShellOptions.endTree`);
 * its timeout and `hook.cancel` always end it. Hooks are not checks and share no state with
 * them: their own slot, their own cards. The server decides what runs, from the project's
 * `.codeden/project.json`; nothing here reads it.
 *
 * A hook is never retried: it may have side effects, so a timeout is a failure, not a reason
 * to run the command twice. Its timeout is the project's own bound (#175's load-aware retry is
 * git-specific today and does not apply here).
 */
export class HookRunner {
  private readonly running = new Map<string, AbortController>();
  /** `pre_tool` runs: several may wait at once, one per parallel tool call. */
  private readonly gating = new Map<string, Set<AbortController>>();

  constructor(
    private readonly supervisor: ProcessSupervisor,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  async run(cmd: RunnerCommandOf<"hook.run">): Promise<RunnerCommandResult<"hook.run">> {
    if (!existsSync(cmd.cwd)) throw cwdMissing(cmd.cwd);
    if (this.running.has(cmd.sessionId)) {
      throw new CommandError("hook_running", "A hook is already running for this session");
    }
    const abort = new AbortController();
    this.running.set(cmd.sessionId, abort);
    const started = Date.now();
    let output = "";
    let total = 0;
    try {
      const result = await this.supervisor.runShell(cmd.command, {
        cwd: cmd.cwd,
        timeoutMs: cmd.timeoutMs,
        // Like an agent's shell (§4.2): tools behave as in CI and never wait on a prompt.
        env: cmd.ciEnv === false ? {} : { CI: this.env.CI || "true" },
        label: `hook: ${cmd.command}`,
        signal: abort.signal,
        endTree: true,
        onOutput: (chunk) => {
          total += chunk.length;
          output = (output + chunk).slice(-HOOK_OUTPUT_LIMIT);
        },
      });
      const killed = result.timedOut || result.cancelled === true;
      return {
        exitCode: killed ? null : result.exitCode,
        timedOut: result.timedOut && result.cancelled !== true,
        cancelled: result.cancelled === true,
        durationMs: Date.now() - started,
        output,
        truncated: total > output.length,
      };
    } finally {
      if (this.running.get(cmd.sessionId) === abort) this.running.delete(cmd.sessionId);
    }
  }

  /**
   * The session's `pre_tool` hooks as a gate its provider asks before a tool call, or undefined
   * when it has none. Matching hooks run in order until one blocks. Exit 2 blocks; a hook that
   * can't answer (timeout, start failure, another exit code) blocks only when `required`.
   * `CODEDEN_PROJECT_DIR` names the project's own folder, so a rule can run a script the agent
   * can't edit in its worktree.
   */
  preToolGate(
    sessionId: string,
    cwd: string,
    hooks: readonly ProjectHook[] = [],
    ciEnv?: boolean,
    projectDir?: string,
  ): PreToolGate | undefined {
    const preTool = hooks.filter((hook) => hook.event === "pre_tool");
    if (preTool.length === 0) return undefined;
    return async (call, signal) => {
      const warnings: string[] = [];
      const matching = preTool.filter((hook) => hookMatches(hook, call.toolName));
      if (matching.length === 0) return { warnings };
      const input = JSON.stringify({ event: "pre_tool", ...call, cwd, sessionId });
      const abort = new AbortController();
      const onAbort = () => abort.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) abort.abort();
      const runs = this.gating.get(sessionId) ?? new Set();
      this.gating.set(sessionId, runs.add(abort));
      try {
        for (const hook of matching) {
          let stderr = "";
          let failure: string | undefined;
          try {
            const result = await this.supervisor.runShell(hook.command, {
              cwd,
              timeoutMs: hookTimeoutMs(hook),
              env: {
                ...(ciEnv === false ? {} : { CI: this.env.CI || "true" }),
                ...(projectDir ? { CODEDEN_PROJECT_DIR: projectDir } : {}),
              },
              label: `hook: ${hook.command}`,
              signal: abort.signal,
              endTree: true,
              input,
              onStderr: (chunk) => {
                // More than is kept, so the trim still has the start of the reason.
                stderr = (stderr + chunk).slice(-16 * HOOK_OUTPUT_LIMIT);
              },
            });
            if (result.cancelled) {
              return { blocked: "The pre_tool hook was cancelled before it answered", warnings };
            }
            if (result.timedOut) failure = `timed out after ${hookTimeoutMs(hook) / 1000}s`;
            else if (result.exitCode === 2) {
              const reason = trimHookOutput(stderr).output || "no reason given";
              warnings.push(`pre_tool hook \`${hook.command}\` blocked ${call.toolName}`);
              return {
                blocked: `Blocked by pre_tool hook \`${hook.command}\`: ${reason}`,
                warnings,
              };
            } else if (result.exitCode === null) failure = "could not start";
            else if (result.exitCode !== 0) failure = `failed (exit ${result.exitCode})`;
          } catch (error) {
            failure = `could not start: ${error instanceof Error ? error.message : String(error)}`;
          }
          if (!failure) continue;
          const what = `pre_tool hook \`${hook.command}\` ${failure}`;
          if (hook.required) {
            warnings.push(`Required ${what}; ${call.toolName} was blocked`);
            return { blocked: `Blocked: required ${what}`, warnings };
          }
          warnings.push(`The ${what}; ${call.toolName} was not blocked by it`);
        }
        return { warnings };
      } finally {
        signal?.removeEventListener("abort", onAbort);
        runs.delete(abort);
        if (runs.size === 0) this.gating.delete(sessionId);
      }
    };
  }

  /** Whether a hook runs for this session now (idle suspension must not cut under it). */
  isBusy(sessionId: string): boolean {
    return this.running.has(sessionId);
  }

  /** Kill the session's running hooks; false when none runs. */
  cancel(sessionId: string): boolean {
    const running = this.running.get(sessionId);
    const all = [...(this.gating.get(sessionId) ?? []), ...(running ? [running] : [])];
    for (const abort of all) abort.abort();
    return all.length > 0;
  }
}
