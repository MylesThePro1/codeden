import { existsSync } from "node:fs";
import {
  HOOK_OUTPUT_LIMIT,
  type RunnerCommandOf,
  type RunnerCommandResult,
} from "@codeden/contracts";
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

  /** Whether a hook runs for this session now (idle suspension must not cut under it). */
  isBusy(sessionId: string): boolean {
    return this.running.has(sessionId);
  }

  /** Kill the session's running hook; false when none runs. */
  cancel(sessionId: string): boolean {
    const abort = this.running.get(sessionId);
    if (!abort) return false;
    abort.abort();
    return true;
  }
}
