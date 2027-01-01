/**
 * Error codes of a file that another program holds for a moment: on Windows a virus scan, a backup
 * or an indexer opens files without sharing, and Node reports EBUSY, EPERM or EACCES until it lets
 * go. ENFILE and EMFILE clear once other handles close.
 */
const TRANSIENT_FS = new Set(["EBUSY", "EPERM", "EACCES", "ENFILE", "EMFILE"]);
const FS_RETRY_DELAYS_MS: readonly number[] = [10, 30, 90, 250];
const LOCK = new Int32Array(new SharedArrayBuffer(4));

function isTransient(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && TRANSIENT_FS.has(code);
}

/**
 * Run a synchronous file operation, and again after about 10, 30, 90 and 250 ms (up to 50% more,
 * at random) while it fails with a transient code. Any other error, and the last one, is thrown.
 * The wait blocks, because the callers are synchronous.
 */
export function retryTransientFs<T>(work: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return work();
    } catch (error) {
      if (attempt >= FS_RETRY_DELAYS_MS.length || !isTransient(error)) throw error;
      const base = FS_RETRY_DELAYS_MS[attempt] ?? 0;
      Atomics.wait(LOCK, 0, 0, base + Math.floor(Math.random() * base * 0.5));
    }
  }
}
