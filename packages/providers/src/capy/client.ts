import type { CapyModel } from "./models";

export interface CapyClientOptions {
  token: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class CapyApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "CapyApiError";
  }
}

export class CapyUnauthorizedError extends CapyApiError {
  constructor(message = "Capy: unauthorized (401)") {
    super(401, message, "unauthorized");
    this.name = "CapyUnauthorizedError";
  }
}

export class CapyRateLimitError extends CapyApiError {
  constructor(
    readonly retryAfterMs: number,
    message = "Capy: rate limited (429)",
  ) {
    super(429, message, "rate_limited");
    this.name = "CapyRateLimitError";
  }
}

/** Capy refused a model selection: 400 with `_tag: "ModelSelection.Rejected"`. */
export class CapyModelRejectedError extends CapyApiError {
  constructor(
    readonly modelId: string | undefined,
    message: string,
  ) {
    super(400, message, "model_rejected");
    this.name = "CapyModelRejectedError";
  }
}

/** A dock (a paired computer) from `GET /api/v1/docks`; the fields the client reads are required, the rest as the API reports them. */
export interface CapyDock {
  id: string;
  name: string;
  online: boolean;
  available: boolean;
  state?: string;
  paused?: boolean;
  verified?: boolean;
  sources?: string[];
  previews?: boolean;
  docker?: string | null;
  maxSandboxes?: number | null;
  default?: boolean;
}

export interface CapyThread {
  id: string;
  status: string;
  createdAt?: string;
  lastModelId?: string | null;
  /** The agent asked the user something. */
  needsYou?: boolean;
}

/** One entry of a thread's transcript. */
export interface CapyMessage {
  id: string;
  source: "user" | "assistant" | "tool";
  text: string;
  tool?: string;
}

/** One frame of the thread stream: `event: <name>` plus a `data:` line. */
export interface CapyStreamFrame {
  /** Where to continue after this frame; only finished messages have one. */
  id?: string;
  event: string;
  data: string;
}

export class CapyClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: CapyClientOptions) {
    this.baseUrl = (opts.baseUrl ?? "https://api.capy.ai").replace(/\/+$/, "");
    this.token = opts.token;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        accept: "application/json",
        ...(init?.headers ?? {}),
      },
    });
    await this.checkResponse(res);
    return res;
  }

  /**
   * Turn a non-2xx response into the typed error for it: 401 never retries, 429 carries the
   * wait the `retry-after` header (or the 429 body's `retryAfterSeconds`) says, and a 400
   * ModelSelection.Rejected is a model refusal.
   */
  private async checkResponse(res: Response): Promise<void> {
    if (res.status === 401) {
      const text = await res.text().catch(() => "");
      throw new CapyUnauthorizedError(text || undefined);
    }
    if (res.status === 429) {
      throw new CapyRateLimitError(await retryAfterMsFrom(res));
    }
    if (!res.ok) throw await errorFromResponse(res);
  }

  async listDocks(): Promise<CapyDock[]> {
    const res = await this.request("/api/v1/docks");
    const body = (await res.json()) as { docks?: CapyDock[] };
    return body.docks ?? [];
  }

  async listModels(): Promise<{ items?: CapyModel[] }> {
    const res = await this.request("/api/v1/models");
    return (await res.json()) as { items?: CapyModel[] };
  }

  async createThread(args: {
    message: string;
    modelId: string;
    deviceId: string;
  }): Promise<CapyThread> {
    const res = await this.request("/api/v1/threads", {
      method: "POST",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        message: args.message,
        model: { modelId: args.modelId },
        device: {
          deviceId: args.deviceId,
          // Capy only runs a thread without a project in a new folder of its own.
          workspace: { kind: "worktree" },
        },
      }),
    });
    return (await res.json()) as CapyThread;
  }

  async sendMessage(threadId: string, text: string, modelId: string): Promise<{ id: string }> {
    const res = await this.request(`/api/v1/threads/${threadId}/message`, {
      method: "POST",
      body: JSON.stringify({ text, model: { modelId }, clientKey: crypto.randomUUID() }),
    });
    return (await res.json()) as { id: string };
  }

  async interrupt(threadId: string): Promise<void> {
    await this.request(`/api/v1/threads/${threadId}/interrupt`, { method: "POST" });
  }

  async getThread(threadId: string): Promise<CapyThread> {
    const res = await this.request(`/api/v1/threads/${threadId}`);
    return (await res.json()) as CapyThread;
  }

  /** The first page of the threads this token can see. */
  async listThreads(): Promise<CapyThread[]> {
    const res = await this.request("/api/v1/threads");
    return ((await res.json()) as { items?: CapyThread[] }).items ?? [];
  }

  /** Everything said in a thread so far. */
  async listMessages(threadId: string): Promise<CapyMessage[]> {
    const all: CapyMessage[] = [];
    let after: string | null | undefined;
    do {
      const from = after ? `?after=${encodeURIComponent(after)}` : "";
      const res = await this.request(`/api/v1/threads/${threadId}/messages${from}`);
      const page = (await res.json()) as { items?: CapyMessage[]; cursor?: string | null };
      all.push(...(page.items ?? []));
      if (page.cursor === after) break;
      after = page.cursor;
    } while (after);
    return all;
  }

  /** The thread's finished messages from after `after` (all without it), then what happens live. */
  async *stream(
    threadId: string,
    signal?: AbortSignal,
    after?: string,
  ): AsyncGenerator<CapyStreamFrame> {
    const from = after ? `?after=${encodeURIComponent(after)}` : "";
    const res = await this.fetchImpl(`${this.baseUrl}/api/v1/threads/${threadId}/stream${from}`, {
      headers: { authorization: `Bearer ${this.token}`, accept: "text/event-stream" },
      signal,
    });
    if (!res.ok || !res.body) {
      await this.checkResponse(res);
      throw new CapyApiError(res.status, `stream failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        // Capy writes CRLF line endings; the frame parser only knows LF.
        // A pair split over two chunks is why the whole buffer is converted, not the chunk.
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
        while (buffer.indexOf("\n\n") >= 0) {
          const idx = buffer.indexOf("\n\n");
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const evt = parseSse(chunk);
          if (evt) yield evt;
        }
      }
    } finally {
      // The stream outlives a run: whoever stops reading must also hang up.
      await reader.cancel().catch(() => undefined);
    }
  }
}

/** The wait a 429 asks for: the `retry-after` header (seconds or an HTTP date), else the body. */
async function retryAfterMsFrom(res: Response): Promise<number> {
  const header = res.headers.get("retry-after");
  if (header !== null) {
    const trimmed = header.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
    const date = Date.parse(trimmed);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  }
  try {
    const body = (await res.json()) as { retryAfterSeconds?: number };
    if (typeof body?.retryAfterSeconds === "number") return body.retryAfterSeconds * 1000;
  } catch {
    // No JSON body: one second is the smallest wait we know.
  }
  return 1000;
}

/** A non-2xx response that isn't 401/429: its typed error, or a generic one. */
async function errorFromResponse(res: Response): Promise<CapyApiError> {
  const text = await res.text().catch(() => "");
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (isModelRejected(body)) {
    const rejected = body as { modelId?: string; message?: string };
    throw new CapyModelRejectedError(
      rejected.modelId,
      rejected.message || "Capy refused the model",
    );
  }
  return new CapyApiError(res.status, text || `Capy request failed (${res.status})`);
}

function isModelRejected(body: unknown): body is { modelId?: string; message?: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as Record<string, unknown>)._tag === "ModelSelection.Rejected"
  );
}

function parseSse(chunk: string): CapyStreamFrame | null {
  let event = "message";
  let id: string | undefined;
  const dataLines: string[] = [];
  for (const line of chunk.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n"), ...(id ? { id } : {}) };
}
