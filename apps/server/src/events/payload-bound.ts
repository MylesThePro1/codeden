/** Largest event payload (UTF-8 bytes of its JSON) one stored row keeps. */
export const DEFAULT_MAX_EVENT_PAYLOAD_BYTES = 262_144;

const TRUNCATION_SUFFIX = (characters: number) => `… [truncated ${characters} characters]`;

/** UTF-8 bytes the value takes in JSON. */
function jsonBytes(value: unknown): number {
  const text = JSON.stringify(value);
  return text === undefined ? 0 : Buffer.byteLength(text, "utf8");
}

/** UTF-8 bytes a string takes as a JSON string (quotes and escapes included). */
function jsonStringBytes(value: string): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * The longest prefix of `value` whose truncated JSON string fits `allowance`, or its truncation
 * marker alone when even that does not fit. The total only grows with the kept prefix (one more
 * character adds at least a byte; the marker shrinks by at most a byte at a digit boundary), so
 * the search is monotone.
 */
function truncateToFit(value: string, allowance: number): string {
  const length = value.length;
  const marker = (kept: number) => TRUNCATION_SUFFIX(length - kept);
  if (jsonStringBytes(value) <= allowance) return value;
  const truncated = (kept: number) => value.slice(0, kept) + marker(kept);
  let low = 0;
  let high = length;
  if (jsonStringBytes(truncated(0)) > allowance) return truncated(0);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonStringBytes(truncated(mid)) <= allowance) low = mid;
    else high = mid - 1;
  }
  return truncated(low);
}

/**
 * `payload` as it may be stored in one event row: returned unchanged (same value) when its JSON
 * fits `maxBytes`; otherwise a bounded copy of the same shape whose longest strings are cut
 * first, each cut ending in `"… [truncated N characters]"` (N the characters removed). Objects
 * stay objects and arrays stay arrays; only strings get shorter. When the JSON fits after
 * cutting, it is at most `maxBytes` (less when the remaining structure alone exceeds it, which
 * strings cannot shrink further). Pure: `payload` is not modified.
 */
export function boundPayload(payload: unknown, maxBytes: number): unknown {
  const limit = Math.max(0, Math.floor(maxBytes));
  let size: number;
  try {
    size = jsonBytes(payload);
  } catch {
    // Not JSON (a cycle, a bigint): nothing measurable to bound, left for the caller to fail on.
    return payload;
  }
  if (size <= limit) return payload;
  if (typeof payload === "string") return truncateToFit(payload, limit - 2);
  if (payload === null || typeof payload !== "object") return payload;
  const root: unknown = JSON.parse(JSON.stringify(payload) as string);
  const holders: { holder: Record<string, unknown>; key: string }[] = [];
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    for (const key of Object.keys(value)) {
      const child = (value as Record<string, unknown>)[key];
      if (typeof child === "string")
        holders.push({ holder: value as Record<string, unknown>, key });
      else walk(child);
    }
  };
  walk(root);
  holders.sort(
    (a, b) =>
      jsonStringBytes(b.holder[b.key] as string) - jsonStringBytes(a.holder[a.key] as string),
  );
  let excess = size - limit;
  for (const { holder, key } of holders) {
    if (excess <= 0) break;
    const original = holder[key] as string;
    const before = jsonStringBytes(original);
    const next = truncateToFit(original, before - excess);
    excess -= before - jsonStringBytes(next);
    holder[key] = next;
  }
  return root;
}
