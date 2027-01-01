import { readTextFile, UnreadableFileError } from "../json-file-retry";
import { ServiceError } from "../services/errors";

/** A runner record made while the ledger couldn't be read, with its time. */
export type HeldRecord = [id: string, backend: string, running: boolean, now: number];

/**
 * The spending ledger's file while another program may hold it or it is damaged. While it can't
 * be read, `RunnerLimits` writes nothing, holds its records here and starts no paid runner.
 * Ported from kingpeti/VisualDen #330.
 */
export class LedgerFile {
  /** Why it can't be read, naming the file and never quoting it; `null` once it could be. */
  private problem: string | null = null;
  private readonly held: HeldRecord[] = [];

  constructor(readonly file: string) {}

  get unreadable(): boolean {
    return this.problem !== null;
  }

  /**
   * The file's JSON through `parse` (`{}` when it is missing), or `undefined` while it is locked,
   * isn't JSON or isn't what `parse` accepts. Such a file is left as it is.
   */
  read<Value>(parse: (value: unknown) => Value): Value | undefined {
    try {
      const text = readTextFile(this.file);
      const value = parse(text === undefined ? {} : JSON.parse(text));
      this.problem = null;
      return value;
    } catch (error) {
      this.problem =
        error instanceof UnreadableFileError
          ? error.message
          : `${this.file} is not a valid spending ledger. It was left as it is: fix or remove it.`;
      return undefined;
    }
  }

  hold(record: HeldRecord): void {
    this.held.push(record);
  }

  /**
   * Applies the held records in order. Each is applied before its write, so all of them are, even
   * when a write fails; the first error is thrown after.
   */
  replay(apply: (...record: HeldRecord) => void): void {
    let failure: unknown;
    for (const record of this.held.splice(0)) {
      try {
        apply(...record);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }

  /** Refuses a paid runner while the ledger can't be read; the message names the file. */
  refusePaid(kind: string): void {
    if (kind === "upstash-box" && this.problem)
      throw new ServiceError(503, "runner_usage_unreadable", this.problem);
  }
}
