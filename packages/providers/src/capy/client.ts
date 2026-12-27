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

export interface CapyDock {
  id: string;
  name: string;
  online: boolean;
  available: boolean;
}

export interface CapyThread {
  id: string;
  status: string;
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
    if (res.status === 401) {
      const text = await res.text().catch(() => "");
      throw new CapyUnauthorizedError(text || undefined);
    }
    if (res.status === 429) {
      const ra = res.headers.get("retry-after");
      const seconds = ra ? Number(ra) : 0;
      const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000;
      throw new CapyRateLimitError(retryAfterMs);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new CapyApiError(res.status, text || `Capy request failed (${res.status})`);
    }
    return res;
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
    workspaceRoot: string;
  }): Promise<CapyThread> {
    const res = await this.request("/api/v1/threads", {
      method: "POST",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        message: args.message,
        model: { modelId: args.modelId },
        device: {
          deviceId: args.deviceId,
          workspace: { kind: "linked", root: args.workspaceRoot },
        },
      }),
    });
    return (await res.json()) as CapyThread;
  }

  async sendMessage(threadId: string, text: string): Promise<void> {
    await this.request(`/api/v1/threads/${threadId}/message`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }

  async interrupt(threadId: string): Promise<void> {
    await this.request(`/api/v1/threads/${threadId}/interrupt`, { method: "POST" });
  }

  async getThread(threadId: string): Promise<CapyThread> {
    const res = await this.request(`/api/v1/threads/${threadId}`);
    return (await res.json()) as CapyThread;
  }

  async *stream(threadId: string, signal?: AbortSignal): AsyncGenerator<{ event: string; data: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/v1/threads/${threadId}/stream`, {
      headers: { authorization: `Bearer ${this.token}`, accept: "text/event-stream" },
      signal,
    });
    if (!res.ok || !res.body) {
      if (res.status === 401) throw new CapyUnauthorizedError();
      if (res.status === 429) {
        const ra = res.headers.get("retry-after");
        throw new CapyRateLimitError((Number(ra) || 1) * 1000);
      }
      throw new CapyApiError(res.status, `stream failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const evt = parseSse(chunk);
        if (evt) yield evt;
      }
    }
  }
}

function parseSse(chunk: string): { event: string; data: string } | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of chunk.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}