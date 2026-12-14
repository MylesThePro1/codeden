/**
 * How long a read the UI needs to render may take before it fails into its error state (with
 * Retry). The request itself isn't cancelled: its answer is just no longer waited for.
 */
export const LOAD_TIMEOUT_MS = 20_000;

/**
 * Settle with `promise`, or reject after `timeoutMs` saying what was loading: a server busy
 * with a large event log can leave a request unanswered for a long time, and a page must never
 * wait on it forever (#27).
 */
export function bounded<T>(
  promise: Promise<T>,
  what: string,
  timeoutMs = LOAD_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `${what} took longer than ${Math.round(timeoutMs / 1000)} s. Retry in a moment.`,
          ),
        ),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
