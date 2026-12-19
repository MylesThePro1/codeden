import { ModelProviderError } from "./errors";

/** One server-sent event: its `event:` name (when given) and its joined `data:` lines. */
export interface SseEvent {
  event?: string;
  data: string;
}

/** A single event's data may not grow past this: a broken stream must not exhaust memory. */
const MAX_EVENT_CHARS = 4 * 1024 * 1024;

/** Default for a whole streamed turn: long enough for a big answer, short enough to give up. */
export const DEFAULT_SSE_TIMEOUT_MS = 120_000;

/**
 * Read a `text/event-stream` body as events. Comments and other fields are ignored, `\r\n`
 * and `\n` both end a line, and the last event is emitted when the body ends without a blank
 * line. Throws `bad-response` when the body is not a stream or one event is too large, and
 * `timeout` when the whole stream outlives `timeoutMs` (the body is cancelled then, never left
 * hanging). `signal` cancels it too.
 */
export async function* readSse(
  body: ReadableStream<Uint8Array> | null,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): AsyncGenerator<SseEvent> {
  if (!body)
    throw new ModelProviderError("bad-response", "The provider returned an empty response");
  const reader = body.getReader();
  const deadline = Date.now() + (opts.timeoutMs ?? DEFAULT_SSE_TIMEOUT_MS);
  const read = async () => {
    if (opts.signal?.aborted) {
      await reader.cancel();
      throw new ModelProviderError("unreachable", "The request was cancelled");
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      await reader.cancel();
      throw new ModelProviderError("timeout", "The model provider's answer took too long");
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new ModelProviderError("timeout", "The model provider's answer took too long"));
          }, remaining);
        }),
      ]);
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | undefined;
  let data: string[] = [];
  const emit = (): SseEvent | undefined => {
    if (data.length === 0) {
      event = undefined;
      return undefined;
    }
    const out = { ...(event ? { event } : {}), data: data.join("\n") };
    event = undefined;
    data = [];
    return out;
  };
  try {
    for (;;) {
      const { done, value } = await read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // A body that ends mid-line still has that line's content (often the last event).
      if (done && buffer && !buffer.endsWith("\n")) buffer += "\n";
      let index = buffer.search(/\r?\n/);
      while (index >= 0) {
        const line = buffer.slice(0, index);
        const rest = buffer.slice(index).replace(/^\r?\n/, "");
        buffer = rest;
        index = buffer.search(/\r?\n/);
        if (line === "") {
          const out = emit();
          if (out) yield out;
        } else if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        if (data.join("\n").length > MAX_EVENT_CHARS)
          throw new ModelProviderError("bad-response", "The provider sent an oversized event");
      }
      if (done) break;
      if (buffer.length > MAX_EVENT_CHARS)
        throw new ModelProviderError("bad-response", "The provider sent an oversized event");
    }
    const out = emit();
    if (out) yield out;
  } finally {
    reader.releaseLock();
  }
}

/** Parse one event's JSON data; a malformed event is a bad response, never silently dropped. */
export function sseJson<T>(event: SseEvent, what: string): T {
  try {
    return JSON.parse(event.data) as T;
  } catch {
    throw new ModelProviderError("bad-response", `${what} sent an event that isn't JSON`);
  }
}
