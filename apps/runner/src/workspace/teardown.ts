import { CLEANUP_TEARDOWN_TIMEOUT_SEC, type RunnerCommandResult } from "@codeden/contracts";
import type { ProcessSupervisor } from "../process/supervisor";

/** One teardown command's audited result, as `workspace.remove` reports it. */
export type TeardownStep = NonNullable<RunnerCommandResult<"workspace.remove">["teardown"]>[number];

/** How long one teardown command may run (the project config contract documents the bound). */
export const TEARDOWN_TIMEOUT_MS = CLEANUP_TEARDOWN_TIMEOUT_SEC * 1000;
/**
 * How long all teardown commands together may take. The server allows a removal five minutes;
 * teardown must leave room for the inspection, the process cleanup and the delete itself.
 */
export const TEARDOWN_BUDGET_MS = 180_000;
/** Output kept per command, in the removal result and the log. */
const TAIL = 2_000;

export interface TeardownOptions {
  supervisor: Pick<ProcessSupervisor, "runShell">;
  log?: (message: string) => void;
  /** Per-command bound (tests). */
  timeoutMs?: number;
  /** Whole-list bound (tests). */
  budgetMs?: number;
  now?: () => number;
}

/**
 * Run a project's `cleanup.teardown` commands in a worktree just before it is removed, one at
 * a time, each with its own timeout and the whole list within one budget. A failure never
 * blocks the removal (the folder is going anyway): it is kept in the step and logged, so the
 * removal outcome carries it. Output is capped per command; the command's own tail is kept.
 */
export async function runTeardown(
  cwd: string,
  commands: readonly string[],
  opts: TeardownOptions,
): Promise<TeardownStep[]> {
  const steps: TeardownStep[] = [];
  if (commands.length === 0) return steps;
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.budgetMs ?? TEARDOWN_BUDGET_MS);
  for (const command of commands) {
    const left = deadline - now();
    if (left <= 0) {
      steps.push({
        command,
        exitCode: null,
        ok: false,
        outputTail: "Not run: the cleanup time budget was spent.",
      });
      opts.log?.(`cleanup: not run (budget spent): ${command}`);
      continue;
    }
    const timeoutMs = Math.min(opts.timeoutMs ?? TEARDOWN_TIMEOUT_MS, left);
    let tail = "";
    const started = now();
    const result = await opts.supervisor.runShell(command, {
      cwd,
      timeoutMs,
      label: `cleanup: ${command}`,
      // Tools must not wait on a prompt in a command nobody watches.
      env: { CI: "true" },
      endTree: true,
      onOutput: (chunk) => {
        tail = (tail + chunk).slice(-TAIL);
      },
    });
    const ok = result.exitCode === 0 && !result.timedOut;
    const outputTail = (
      result.timedOut ? `${tail}\n[timed out after ${Math.round(timeoutMs / 1000)} s]` : tail
    )
      .trim()
      .slice(-TAIL);
    steps.push({ command, exitCode: result.exitCode, ok, ...(outputTail ? { outputTail } : {}) });
    opts.log?.(
      `cleanup: ${command} ${ok ? "succeeded" : `failed (exit ${result.exitCode ?? "none"})`} in ${now() - started} ms${outputTail ? `: ${outputTail}` : ""}`,
    );
  }
  return steps;
}
