import { CODEDEN_VERSION } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../errors";
import { GithubNotConnectedError, GithubRateLimitError } from "../github/client";
import type { GiteaAuth, GiteaToken } from "./auth";

export interface GiteaClientDeps {
  /** Web root of the server (its Gitea CLI login's URL); the API is under `/api/v1`. */
  serverUrl: string;
  auth: GiteaAuth;
  /** `fetch` (tests pass a fake Gitea). */
  fetch?: typeof fetch;
}

export interface GiteaRequest {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Read the body as text (diffs) instead of JSON. */
  text?: boolean;
}

/** Items per page: Gitea's default maximum. */
export const PAGE_SIZE = 50;

/**
 * Gitea's REST API with the user's Gitea login (§9 Forges): the token comes from `GiteaAuth` on
 * every call and is only ever sent to its own server. A 401 asks once more; failures become the
 * same `ServiceError` codes the GitHub client uses (`github_not_found`, `github_conflict`, ...),
 * so callers handle both forges alike.
 */
export class GiteaClient {
  readonly serverUrl: string;
  readonly auth: GiteaAuth;

  constructor(private readonly deps: GiteaClientDeps) {
    this.serverUrl = deps.serverUrl.replace(/\/+$/, "");
    this.auth = deps.auth;
  }

  /** One request; the parsed JSON (or text), null for an empty body. */
  async request<T>(path: string, req: GiteaRequest = {}): Promise<T> {
    const token = await this.deps.auth.token(this.serverUrl);
    if (!token) throw notConnected(this.deps.auth.lastReason(this.serverUrl));
    try {
      return await this.send<T>(path, req, token);
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error;
      // The token was revoked or the login changed: ask again once.
      this.deps.auth.invalidate(this.serverUrl, token);
      const fresh = await this.deps.auth.token(this.serverUrl);
      if (!fresh || fresh.value === token.value) throw await this.rejected();
      try {
        return await this.send<T>(path, req, fresh);
      } catch (retryError) {
        if (retryError instanceof Unauthorized) {
          this.deps.auth.invalidate(this.serverUrl, fresh);
          throw await this.rejected();
        }
        throw retryError;
      }
    }
  }

  /** Every page of a list (up to `maxPages`), oldest page first. */
  async paginate<T>(path: string, query: GiteaRequest["query"] = {}, maxPages = 20): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const items = await this.request<T[] | null>(path, {
        query: { ...query, page, limit: PAGE_SIZE },
      });
      out.push(...(items ?? []));
      if (!items || items.length < PAGE_SIZE) break;
    }
    return out;
  }

  private async rejected(): Promise<GithubNotConnectedError> {
    const login = await this.deps.auth.loginCommand(this.serverUrl);
    return new GithubNotConnectedError(
      `${this.serverUrl} rejected the token. Run \`${login}\` again or set a new Gitea token.`,
    );
  }

  private async send<T>(path: string, req: GiteaRequest, token: GiteaToken): Promise<T> {
    const url = new URL(`${this.serverUrl}/api/v1${path}`);
    for (const [key, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    let res: Response;
    try {
      res = await (this.deps.fetch ?? fetch)(url, {
        method: req.method ?? "GET",
        headers: {
          authorization: `token ${token.value}`,
          accept: req.text ? "text/plain" : "application/json",
          "user-agent": `codeden/${CODEDEN_VERSION}`,
          ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
        redirect: "error",
      });
    } catch (error) {
      throw new ServiceError(502, "github_error", `Gitea request failed: ${errorMessage(error)}`);
    }
    if (res.status === 401) throw new Unauthorized();
    const raw = await res.text();
    if (!res.ok) throw toGiteaError(res.status, raw, res.headers.get("retry-after"));
    if (req.text) return raw as T;
    if (!raw.trim()) return null as T;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new ServiceError(502, "github_error", "Gitea answered with something that isn't JSON");
    }
  }
}

class Unauthorized extends Error {}

function notConnected(reason: string | null): GithubNotConnectedError {
  return new GithubNotConnectedError(
    reason ?? "Gitea is not connected: log in with the Gitea CLI.",
  );
}

/** A failed response as a `ServiceError` with the GitHub client's codes. */
export function toGiteaError(status: number, body: string, retryAfter: string | null): Error {
  let message = body.trim().slice(0, 500);
  try {
    const data = JSON.parse(body) as { message?: unknown };
    if (typeof data.message === "string" && data.message) message = data.message;
  } catch {
    // Not JSON: keep the text.
  }
  message = `Gitea: ${message || `HTTP ${status}`}`;
  if (status === 429) {
    const seconds = Number(retryAfter);
    return new GithubRateLimitError(Date.now() + (seconds >= 0 ? seconds * 1000 : 60_000));
  }
  if (status === 404) return new ServiceError(404, "github_not_found", message);
  if (status === 403) return new ServiceError(403, "github_forbidden", message);
  if (status === 409) return new ServiceError(409, "github_conflict", message);
  if (status === 422) return new ServiceError(422, "github_validation", message);
  if (status === 405) return new ServiceError(409, "github_not_allowed", message);
  return new ServiceError(502, "github_error", message);
}
