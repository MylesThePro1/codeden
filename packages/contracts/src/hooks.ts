import { z } from "zod";
import { HookEvent } from "./project-config";

/** Characters of a hook's output kept on its card (the end of it). */
export const HOOK_OUTPUT_LIMIT = 4_000;

/** `NoticeItem.code` of a hook run's card in the transcript; its `data` is `HookRunData`. */
export const HOOK_RUN_NOTICE = "hook_run";

/** `NoticeItem.code` of a warning about the project's `pre_tool` hooks. */
export const PRE_TOOL_HOOK_NOTICE = "pre_tool_hook";

/** The id of a hook run's card: `runId` is unique per run (a hook may run many times a turn). */
export function hookRunItemId(turnId: string, runId: string): string {
  return `hook-${turnId}-${runId}`;
}

/** Where a hook run is. */
export const HookRunStatus = z.enum(["running", "passed", "failed", "timed_out", "cancelled"]);
export type HookRunStatus = z.infer<typeof HookRunStatus>;

/**
 * `data` of a hook run's card (`NoticeItem` with `code: HOOK_RUN_NOTICE`), added to the turn
 * the hook ran after. It is `in_progress` while the command runs and `completed` once it has a
 * status. Hook output is the project's own command output; it is bounded like a check's.
 */
export const HookRunData = z.object({
  event: HookEvent,
  command: z.string().min(1),
  /** `post_tool`: the tool the hook filtered on, when it has a matcher. */
  matcher: z.string().optional(),
  /** `post_tool`: the tool call that triggered it. */
  toolName: z.string().optional(),
  status: HookRunStatus,
  /** Null until it exits, and when it was killed (timed out, cancelled). */
  exitCode: z.int().nullable(),
  durationMs: z.int().nonnegative().optional(),
  /** The end of its combined output, at most `HOOK_OUTPUT_LIMIT` characters. */
  output: z.string().max(HOOK_OUTPUT_LIMIT).optional(),
  /** The output was longer than what is kept. */
  truncated: z.boolean().optional(),
  /** Why it couldn't run or finish (the runner went away, the folder is gone). */
  error: z.string().max(2_000).optional(),
});
export type HookRunData = z.infer<typeof HookRunData>;
