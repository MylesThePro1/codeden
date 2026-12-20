/**
 * Contention on CodeDen's own SQLite database. The server is the only writer (one connection,
 * its home claimed by the `.owner` lock in server.ts), so a busy error means another process
 * holds the file past `busy_timeout` (a manual sqlite3 session, a backup). The other writer
 * finishes on its own, so writes retry instead of failing the caller. `node:sqlite` is
 * synchronous, so the waits block the event loop briefly - exactly as a `busy_timeout` wait
 * inside SQLite already does. Writers must retry the whole transaction, never a partial write,
 * so the event log and its projections stay in one transaction.
 */

import { databaseFailure } from "@codeden/providers";

const BUSY = /database (table )?is (locked|busy)|sqlite_busy/i;
const LOCK = new Int32Array(new SharedArrayBuffer(4));

/** Waits before each retry of a write that found the database busy. */
export const DATABASE_BUSY_DELAYS_MS: readonly number[] = [50, 150, 400, 1_000];

/**
 * Whether a failure is the database being held by another process (SQLITE_BUSY/SQLITE_LOCKED).
 * Drizzle wraps the driver error, so the code and the message are read from the cause chain.
 */
export function isDatabaseBusy(error: unknown): boolean {
  const failure = databaseFailure(error);
  if (failure) return failure.kind === "busy";
  const text = error instanceof Error ? error.message : String(error ?? "");
  return BUSY.test(text);
}

/**
 * Run `work`, retrying it while it fails on database contention. Anything else, and contention
 * past the last delay, is thrown as it is. For transactions, `work` must be the whole
 * transaction function so a retry re-runs it from scratch.
 */
export function retryOnDatabaseBusy<T>(
  work: () => T,
  delaysMs: readonly number[] = DATABASE_BUSY_DELAYS_MS,
): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return work();
    } catch (error) {
      if (attempt >= delaysMs.length || !isDatabaseBusy(error)) throw error;
      const base = delaysMs[attempt] ?? 0;
      Atomics.wait(LOCK, 0, 0, base + Math.floor(Math.random() * base * 0.5));
    }
  }
}
