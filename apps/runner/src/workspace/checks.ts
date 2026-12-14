import { existsSync } from "node:fs";
import {
  CHECK_OUTPUT_LIMIT,
  DEFAULT_PROJECT_BUILDS,
  type RunnerCommandOf,
  type RunnerCommandResult,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { cwdMissing } from "../git/exec";
import { BuildCancelled, BuildQueue } from "../process/build-queue";
import type { ProcessSupervisor } from "../process/supervisor";

/**
 * A session's project checks (§9 Project checks), run one at a time per session at the
 * server's request: `check.run` runs a command in the session's folder and answers with how it
 * ended and the end of its output; `check.cancel` (and `session.stop`) kills it, also while it
 * still waits for a build slot. A check ends when its own process exits, taking what it left
 * running in the background with it (`RunShellOptions.endTree`, which its result doesn't wait
 * for); its timeout and `check.cancel` always end it and free the session's slot. The server
 * decides what runs, from the checks it froze on the session; nothing here reads
 * `.codeden/project.json`. Checks of one project share `BuildQueue`'s limit, so heavy builds wait
 * in line instead of all starting at once; the timeout counts from when a check starts.
 */
export class CheckRunner {
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly supervisor: ProcessSupervisor,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly builds?: BuildQueue,
  ) {}

  async run(cmd: RunnerCommandOf<"check.run">): Promise<RunnerCommandResult<"check.run">> {
    if (!existsSync(cmd.cwd)) throw cwdMissing(cmd.cwd);
    if (this.running.has(cmd.sessionId)) {
      throw new CommandError("check_running", "A check is already running for this session");
    }
    const abort = new AbortController();
    this.running.set(cmd.sessionId, abort);
    let started = Date.now();
    let output = "";
    let total = 0;
    const run = () => {
      started = Date.now();
      return this.supervisor.runShell(cmd.command, {
        cwd: cmd.cwd,
        timeoutMs: cmd.timeoutMs,
        // Like an agent's shell (§4.2): tools behave as in CI and never wait on a prompt.
        env: cmd.ciEnv === false ? {} : { CI: this.env.CI || "true" },
        label: `check: ${cmd.command}`,
        signal: abort.signal,
        // A server or watcher a check leaves behind goes with it, and can't hold up its end.
        endTree: true,
        onOutput: (chunk) => {
          total += chunk.length;
          output = (output + chunk).slice(-CHECK_OUTPUT_LIMIT);
        },
      });
    };
    try {
      const result = await (this.builds
        ? this.builds.run(
            cmd.projectPath ?? cmd.cwd,
            cmd.maxConcurrent ?? DEFAULT_PROJECT_BUILDS,
            abort.signal,
            run,
          )
        : run());
      const killed = result.timedOut || result.cancelled === true;
      return {
        exitCode: killed ? null : result.exitCode,
        timedOut: result.timedOut && result.cancelled !== true,
        cancelled: result.cancelled === true,
        durationMs: Date.now() - started,
        output,
        truncated: total > output.length,
      };
    } catch (error) {
      if (!(error instanceof BuildCancelled)) throw error;
      return {
        exitCode: null,
        timedOut: false,
        cancelled: true,
        durationMs: 0,
        output: "",
        truncated: false,
      };
    } finally {
      if (this.running.get(cmd.sessionId) === abort) this.running.delete(cmd.sessionId);
    }
  }

  /** Kill the session's running check, or take it out of the build line; false when none waits. */
  cancel(sessionId: string): boolean {
    const abort = this.running.get(sessionId);
    if (!abort) return false;
    abort.abort();
    return true;
  }
}
