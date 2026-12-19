import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * Background commands (#86, DESIGN §7.1): long-running shell commands an agent starts without
 * blocking its turn (`run_background`). The runner owns each process tree — the same ownership
 * rules as checks and terminals — and reports completion when it ends, however long after the
 * turn that started it. Stopping or archiving the session kills the tree explicitly: no orphans.
 */

/** Concurrent background commands a session may run by default. */
export const BACKGROUND_LIMIT = 2;
/** Concurrent background commands while the machine is busy (performance mode, #8). */
export const BACKGROUND_LIMIT_BUSY = 1;
/**
 * Box-wide concurrent background commands for a machine with `cores` cores: one lane per core
 * but one core left for the server, the UI and the agents themselves — the safety valve that
 * keeps 30 sessions × 2 commands from becoming 60 simultaneous builds on a small box (#86
 * review). An operator can override it (`CODEDEN_BACKGROUND_GLOBAL`); the runner enforces the
 * value it is given, and defaults to this on its own machine.
 */
export function backgroundGlobalLimitForCores(cores: number): number {
  return Math.max(1, Math.floor(cores) - 1);
}
/** Characters of a command's output kept on its notice and wake message (the end of it). */
export const BACKGROUND_TAIL_LIMIT = 4_000;
/** Characters of one failing command's output quoted to the agent in its wake message. */
export const BACKGROUND_MESSAGE_TAIL = 2_000;
/** Most output the runner holds for the full-log artifact (the end of it). */
export const BACKGROUND_FULL_LIMIT = 1_000_000;
/** Default kill-after for a background command that never ends on its own. */
export const BACKGROUND_DEFAULT_TIMEOUT_MS = 3_600_000;
/** Longest kill-after an agent may ask for (24 hours). */
export const BACKGROUND_MAX_TIMEOUT_MS = 86_400_000;

/** Where a background command is. */
export const BackgroundCommandState = z.enum([
  "running",
  "completed",
  "failed",
  "timed_out",
  "stopped",
]);
export type BackgroundCommandState = z.infer<typeof BackgroundCommandState>;

/**
 * One background command, as the runner reports it. The full output is not part of the command:
 * the completion event carries it (`output`) so the server can store it as an artifact
 * (`outputRef`) while the transcript keeps only `outputTail`.
 */
export const BackgroundCommand = z.object({
  id: Id,
  sessionId: Id,
  /** What the agent called it (its command line, shortened, when it named none). */
  label: z.string().min(1),
  /** The shell command line running in the session's folder. */
  command: z.string().min(1),
  state: BackgroundCommandState,
  startedAt: Timestamp,
  endedAt: Timestamp.optional(),
  /** Null while running, and when it was killed (timed out, stopped). */
  exitCode: z.int().nullable(),
  durationMs: z.int().nonnegative().optional(),
  /** The end of its combined output so far, at most `BACKGROUND_TAIL_LIMIT` characters. */
  outputTail: z.string().max(BACKGROUND_TAIL_LIMIT).default(""),
  /** The output was longer than `outputTail`. */
  outputTruncated: z.boolean().optional(),
  /** How many characters it printed in all (the held full output may be shorter). */
  outputChars: z.int().nonnegative().default(0),
  /** The artifact holding the server's copy of the full log (`outputRef` of the sketch). */
  outputRef: Id.optional(),
  /** The runner-side shell pid, while its tree is tracked (tests assert it dies on stop). */
  pid: z.int().positive().optional(),
});
export type BackgroundCommand = z.infer<typeof BackgroundCommand>;

/** `NoticeItem.code` of a background command's completion card; its `data` is `BackgroundRunData`. */
export const BACKGROUND_RUN_NOTICE = "background_command";

/** The id of a command's completion card in the transcript it follows. */
export function backgroundRunItemId(commandId: string): string {
  return `background-${commandId}`;
}

/** `data` of a background command's completion card (`NoticeItem` code `BACKGROUND_RUN_NOTICE`). */
export const BackgroundRunData = z.object({
  command: BackgroundCommand,
});
export type BackgroundRunData = z.infer<typeof BackgroundRunData>;

/** The end of `text`, at most `limit` characters (the tail every cap above keeps). */
export function tailOf(text: string, limit: number): string {
  return text.length > limit ? text.slice(-limit) : text;
}

/** A short label for a command line: its first line, at most 80 characters. */
export function backgroundLabel(command: string, label?: string): string {
  const named = label?.trim();
  if (named) return named.slice(0, 80);
  const first = (command.split(/\r?\n/).find((l) => l.trim()) ?? command).trim();
  return (first.length > 80 ? `${first.slice(0, 79)}…` : first) || "command";
}
