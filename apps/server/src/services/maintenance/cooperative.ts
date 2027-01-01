/** Rows read per chunk when background upkeep scans stored items (#640). */
export const ITEMS_SCAN_CHUNK = 500;

/** Lets pending timers, I/O and HTTP requests run before background work continues (#640). */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
