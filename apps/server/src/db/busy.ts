/**
 * Contention on CodeDen's own SQLite database. The server is the only writer (one connection,
 * its home claimed by the `.owner` lock in server.ts), so a busy error means another process
 * holds the file past `busy_timeout` (a manual sqlite3 session, a backup). The other writer
 * finishes on its own, so writes retry instead of failing the caller. `node:sqlite` is
 * synchronous, so the waits block the event loop briefly - exactly as a `busy_timeout` wait
 * inside SQLite already does. Writers must retry the whole transaction, never a partial write,
 * so the event log and its projections stay in one transaction.
 */

const BUSY = /database (table )?is (locked|busy)|sqlite_busy/i;
const LOCK = new Int32Array(new SharedArrayBuffer(4));

/** Waits before each retry of a write that found the database busy. */
export const DATABASE_BUSY_DELAYS_MS: readonly number[] = [50, 150, 400, 1_000];

/**
 * Whether a failure is the database being held by another process (SQLITE_BUSY/SQLITE_LOCKED).
 * Drizzle wraps the driver error, so the cause chain carries the code and the message.
 */
export function isDatabaseBusy(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth++) {
    const e = current as { errcode?: unknown; message?: unknown; cause?: unknown };
    // Extended codes keep the primary code in the low byte (SQLITE_BUSY_SNAPSHOT and friends).
    if (typeof e.errcode === "number" && ((e.errcode & 0xff) === 5 || (e.errcode & 0xff) === 6)) {
      return true;
    }
    if (typeof e.message === "string" && BUSY.test(e.message)) return true;
    current = e.cause;
  }
  return false;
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
