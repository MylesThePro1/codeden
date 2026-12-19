import { CODEDEN_VERSION } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../errors";
import type { BitbucketAuth, BitbucketToken } from "./auth";

/** Bitbucket is not connected (no keychain token), or rejected it. */
export class BitbucketNotConnectedError extends ServiceError {
  constructor(message = "Bitbucket is not connected. Add a Bitbucket token in Settings.") {
    super(409, "bitbucket_not_connected", message);
    this.name = "BitbucketNotConnectedError";
  }
}

/** The Bitbucket rate limit was hit; retry after `resetAt` (epoch ms). */
export class BitbucketRateLimitError extends ServiceError {
  constructor(readonly resetAt: number) {
    super(
      503,
      "bitbucket_rate_limited",
      `Bitbucket rate limit reached until ${new Date(resetAt).toISOString()}`,
    );
    this.name = "BitbucketRateLimitError";
  }
}

/** One page of Bitbucket's paginated REST responses. */
export interface BitbucketPage<T> {
  values: T[];
  next?: string | null;
}

export interface BitbucketClientDeps {
  auth: BitbucketAuth;
  /** `fetch` (tests pass a fake Bitbucket). */
  fetch?: typeof fetch;
  /** API base URL (default `https://api.bitbucket.org/2.0`). */
  baseUrl?: string;
}

/**
 * Bitbucket Cloud's REST API with CodeDen's auth handling: the token comes from `BitbucketAuth`
 * on every call (sent as a bearer header, never stored in a URL or logged), a 401 refreshes it
 * once, rate limits become `BitbucketRateLimitError`, and other failures become `ServiceError`s
 * with Bitbucket's message.
 */
export class BitbucketClient {
  constructor(private readonly deps: BitbucketClientDeps) {}

  /** GET one path (e.g. `/repositories/acme/widgets/issues`) with query parameters. */
  async get<T>(
    path: string,
    params: Record<string, string | number | boolean | undefined> = {},
  ): Promise<T> {
    const token = await this.token();
    return this.request<T>(this.url(path, params), token);
  }

  /** Follow `next` links, at most `maxPages` pages; all `values` in order. */
  async paginate<T>(
    path: string,
    params: Record<string, string | number | boolean | undefined> = {},
    maxPages = 5,
  ): Promise<T[]> {
    const out: T[] = [];
    let url: string | null = this.url(path, params);
    for (let page = 0; url && page < maxPages; page++) {
      const token = await this.token();
      const body: BitbucketPage<T> = await this.request<BitbucketPage<T>>(url, token);
      out.push(...(body.values ?? []));
      url = body.next ?? null;
    }
    return out;
  }

  private async token(): Promise<BitbucketToken> {
    const token = await this.deps.auth.token();
    if (!token) throw new BitbucketNotConnectedError(this.deps.auth.lastReason() ?? undefined);
    return token;
  }

  private base(): string {
    return (this.deps.baseUrl ?? "https://api.bitbucket.org/2.0").replace(/\/+$/, "");
  }

  private url(path: string, params: Record<string, string | number | boolean | undefined>): string {
    const url = new URL(`${this.base()}${path.startsWith("/") ? path : `/${path}`}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  private async request<T>(url: string, token: BitbucketToken): Promise<T> {
    let res: Response;
    try {
      res = await (this.deps.fetch ?? fetch)(url, {
        headers: {
          Authorization: `Bearer ${token.value}`,
          Accept: "application/json",
          "User-Agent": `codeden/${CODEDEN_VERSION}`,
        },
      });
    } catch (error) {
      throw new ServiceError(
        502,
        "bitbucket_error",
        `Bitbucket request failed: ${errorMessage(error)}`,
      );
    }
    if (res.status === 401) {
      this.deps.auth.invalidate();
      throw new BitbucketNotConnectedError(
        "Bitbucket rejected the token. Add a new one in Settings.",
      );
    }
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      throw new BitbucketRateLimitError(Date.now() + (seconds > 0 ? seconds : 60) * 1000);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const detail = text.trim().slice(0, 500);
      const message = `Bitbucket: ${detail || res.statusText || `HTTP ${res.status}`}`;
      if (res.status === 404) throw new ServiceError(404, "bitbucket_not_found", message);
      if (res.status === 403) throw new ServiceError(403, "bitbucket_forbidden", message);
      if (res.status === 400) throw new ServiceError(400, "bitbucket_validation", message);
      throw new ServiceError(502, "bitbucket_error", message);
    }
    return (await res.json()) as T;
  }
}
