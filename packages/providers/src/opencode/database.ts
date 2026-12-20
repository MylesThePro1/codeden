/**
 * Contention on OpenCode's shared database. Every `opencode serve` CodeDen starts reads the
 * same SQLite file (`~/.local/share/opencode/opencode.db`), so with many sessions open at once
 * SQLite answers a write with "database is locked" / "Storage is in use by another process",
 * and servers started together after an update race the same schema migration ("Failed to
 * execute statement", e.g. a table that already exists). Nothing is lost: the other writer
 * finishes and the statement runs again, so these are retried instead of failed (#16).
 */

import { databaseFailure } from "../util/database-error";

/**
 * SQLite contention messages, as OpenCode reports them (see above). The bare "Failed to
 * execute statement" prefix alone is not enough - it must carry the contention cause.
 */
const CONTENTION =
  /failed to execute statement.*(locked|busy|in use|already exists)|storage is in use|database (table )?is (locked|busy)|sqlite_busy/i;

/** Whether a failure is the shared database being busy, which clears on its own. */
export function isDatabaseContention(error: unknown): boolean {
  // The structured code and cause chain first: a message may only say "Failed to execute
  // statement" while the driver's SQLITE_BUSY sits in a wrapped field or a cause.
  const failure = databaseFailure(error);
  if (failure) return failure.kind === "busy";
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return CONTENTION.test(text);
}

/** Waits before each retry of a step that hit database contention. */
export const DATABASE_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 10_000];

/**
 * Run `work`, retrying it while it fails on database contention: after a short wait the other
 * writer has finished and the same step succeeds. Anything else, and contention past the last
 * delay, is thrown as it is. Only steps OpenCode refused (nothing was queued or written) may
 * be wrapped, so a retry never repeats work that already ran. A `signal` abort ends the waits
 * at once instead of sleeping through them.
 */
export async function retryOnDatabaseContention<T>(
  work: () => Promise<T>,
  delaysMs: readonly number[] = DATABASE_RETRY_DELAYS_MS,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= delaysMs.length || !isDatabaseContention(error)) throw error;
      await sleep(delaysMs[attempt] ?? 0, signal);
      if (signal?.aborted) throw abortReason(signal);
    }
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Aborted");
}

/** Wait `ms`, or less when `signal` aborts. Leaves no listener behind. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
