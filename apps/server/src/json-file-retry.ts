import { readFileSync, renameSync, rmSync } from "node:fs";
import { retryTransientFs } from "@codeden/providers";

/**
 * Retry-safe JSON file helpers for files another program may hold (ported from
 * kingpeti/VisualDen #330, which carries retryTransientFs from this fork).
 */

/**
 * A file that exists but stayed locked or unreadable after the retries. Callers must not take it
 * for empty nor write over it. The message names the file and the error code, never its contents.
 */
export class UnreadableFileError extends Error {
  constructor(
    readonly file: string,
    readonly code: string,
  ) {
    super(`Cannot read ${file} (${code}). It was left as it is.`);
    this.name = "UnreadableFileError";
  }
}

/**
 * `read()`, or `undefined` while the file stays locked: for a caller that asks again soon, such as
 * the loop that waits for the runner's lock file, where "not yet" is the right answer.
 */
export function orWhileLocked<Value>(read: () => Value): Value | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof UnreadableFileError) return undefined;
    throw error;
  }
}

/** The file's text; `undefined` only when it is missing. Busy and access errors are retried. */
export function readTextFile(file: string): string | undefined {
  try {
    return retryTransientFs(() => readFileSync(file, "utf8"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return undefined;
    throw new UnreadableFileError(file, code ?? "read error");
  }
}

/** Rename `tmp` over `file`, retrying a busy target; when it fails for good, `tmp` is removed. */
export function renameOver(tmp: string, file: string): void {
  try {
    retryTransientFs(() => renameSync(tmp, file));
  } catch (error) {
    try {
      retryTransientFs(() => rmSync(tmp, { force: true }));
    } catch {
      // The program that held the target may hold the temp file too. The rename's error below
      // says what went wrong; this one would hide it.
    }
    throw error;
  }
}
