/**
 * The CodeDen HTTP API, as much as the extension needs. No `vscode` import here: this module is
 * plain TypeScript, so the unit tests drive it against a fake server.
 *
 * The response types are a narrow local mirror of `@codeden/contracts` (project, session and
 * inbox fields the extension reads). The extension ships as a standalone VSIX, so it cannot
 * take a runtime or type dependency on the workspace package; keep this in step with the
 * contracts when the API changes.
 */

export interface HealthResponse {
  ok: boolean;
  name: string;
  version: string;
  uptimeSec: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
}

export interface SessionSummary {
  id: string;
  projectId: string | null;
  title: string | null;
  purpose: string;
  status: string;
  archivedAt?: string | null;
}

export interface InboxItemSummary {
  id: string;
  kind: string;
  status: string;
  title: string;
  body: string | null;
  sessionId: string | null;
  requestId: string | null;
}

/** `GET /api/snapshot`, the fields used here. */
export interface Snapshot {
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  inbox: InboxItemSummary[];
}

/** `POST /api/sessions/:id/messages`. */
export interface SendMessageResponse {
  status: "sent" | "queued" | "steered";
}

export interface CodeDenApiOptions {
  /** Server root, e.g. `http://127.0.0.1:4318` (a trailing slash is fine). */
  baseUrl: string;
  /** Bearer token: a #176 scoped token once it exists; the local install token otherwise. */
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** A failed API call: `status` 0 means the server could not be reached at all. */
export class CodeDenApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "CodeDenApiError";
  }
}

export class CodeDenApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: CodeDenApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("/api/health");
  }

  snapshot(): Promise<Snapshot> {
    return this.request<Snapshot>("/api/snapshot");
  }

  sendMessage(sessionId: string, text: string): Promise<SendMessageResponse> {
    return this.request<SendMessageResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/messages`,
      { method: "POST", body: { input: { text, attachments: [] }, whenBusy: "queue" } },
    );
  }

  /** Answer an approval request the same way the web UI does. */
  respond(
    sessionId: string,
    requestId: string,
    decision: "allow_once" | "allow_session" | "deny",
  ): Promise<void> {
    return this.request<void>(`/api/sessions/${encodeURIComponent(sessionId)}/respond`, {
      method: "POST",
      body: { requestId, response: { kind: "approval", decision } },
    });
  }

  private async request<T>(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 15_000);
    timer.unref?.();
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${this.options.token}`,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: controller.signal,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CodeDenApiError(0, `CodeDen is unreachable at ${this.baseUrl}: ${reason}`);
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new CodeDenApiError(
        response.status,
        `CodeDen answered ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
      );
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

/** The open inbox items that wait on an approval answer. */
export function pendingApprovals(snapshot: Snapshot): InboxItemSummary[] {
  return snapshot.inbox.filter(
    (item) =>
      item.status === "open" &&
      item.kind === "approval" &&
      item.sessionId !== null &&
      item.requestId !== null,
  );
}
