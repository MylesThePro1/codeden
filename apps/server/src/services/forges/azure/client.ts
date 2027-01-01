import type { AzureDevOpsRepo } from "@codeden/contracts";
import { ServiceError } from "../../errors";
import type { AzureDevOpsAuth } from "./auth";

/** No PAT is saved, or Azure DevOps refused it (expired, wrong organization, wrong scope). */
export class AzureNotConnectedError extends ServiceError {
  constructor(
    message = "Azure DevOps is not connected. Save a personal access token with Code, Build and Work Items (read and write) scopes in Settings.",
  ) {
    super(409, "azure_not_connected", message);
    this.name = "AzureNotConnectedError";
  }
}

/** Azure DevOps asked us to back off; retry after `resetAt` (epoch ms). */
export class AzureRateLimitError extends ServiceError {
  constructor(readonly resetAt: number) {
    super(
      503,
      "azure_rate_limited",
      `Azure DevOps rate limit reached until ${new Date(resetAt).toISOString()}`,
    );
    this.name = "AzureRateLimitError";
  }
}

export interface AzureDevOpsClientDeps {
  auth: AzureDevOpsAuth;
  /** `fetch` used for every request (tests pass a fake Azure DevOps). */
  fetch?: typeof fetch;
  /** REST `api-version`; Azure DevOps keeps old versions working for years. */
  apiVersion?: string;
}

/** Where a REST path hangs: under the project (`_apis/git/...`) or the collection (`_apis/wit/...`). */
export type AzureApiScope = "project" | "collection";

/** Build one Azure DevOps REST URL, always with an `api-version`. */
export function azureApiUrl(
  repo: AzureDevOpsRepo,
  path: string,
  params: Record<string, string> = {},
  scope: AzureApiScope = "project",
  apiVersion = "7.1",
): string {
  const base = repo.baseUrl.replace(/\/+$/, "");
  const root = scope === "project" ? `${base}/${encodeURIComponent(repo.project)}` : base;
  const url = new URL(`${root}/_apis/${path.replace(/^\/+/, "")}`);
  url.searchParams.set("api-version", apiVersion);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * A small Azure DevOps REST client: PAT auth, JSON, and error mapping. One client serves every
 * organization (each call carries its repository's `baseUrl`), because the PAT lives in the
 * user's keychain, not the client.
 */
export class AzureDevOpsClient {
  constructor(private readonly deps: AzureDevOpsClientDeps) {}

  get<T>(
    repo: AzureDevOpsRepo,
    path: string,
    params: Record<string, string> = {},
    scope: AzureApiScope = "project",
    opts: { apiVersion?: string } = {},
  ): Promise<T> {
    return this.request<T>("GET", repo, path, params, scope, undefined, opts);
  }

  post<T>(
    repo: AzureDevOpsRepo,
    path: string,
    body: unknown,
    params: Record<string, string> = {},
    scope: AzureApiScope = "project",
    opts: { apiVersion?: string; contentType?: string } = {},
  ): Promise<T> {
    return this.request<T>("POST", repo, path, params, scope, body, opts);
  }

  /**
   * PATCH with an Azure JSON Patch body (`[{ op, path, value }]`), the shape work-item
   * updates take. Pass `contentType: "application/json"` for a plain JSON PATCH (completing
   * a pull request carries an object, not operations).
   */
  patch<T>(
    repo: AzureDevOpsRepo,
    path: string,
    body: unknown,
    params: Record<string, string> = {},
    scope: AzureApiScope = "project",
    opts: { apiVersion?: string; contentType?: string } = {},
  ): Promise<T> {
    return this.request<T>("PATCH", repo, path, params, scope, body, {
      ...opts,
      contentType: opts.contentType ?? "application/json-patch+json",
    });
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH",
    repo: AzureDevOpsRepo,
    path: string,
    params: Record<string, string>,
    scope: AzureApiScope,
    body?: unknown,
    opts: { apiVersion?: string; contentType?: string } = {},
  ): Promise<T> {
    const token = await this.deps.auth.token();
    if (!token) throw new AzureNotConnectedError();
    const url = azureApiUrl(repo, path, params, scope, opts.apiVersion ?? this.deps.apiVersion);
    let res: Response;
    try {
      res = await (this.deps.fetch ?? fetch)(url, {
        method,
        headers: {
          // Azure DevOps takes the PAT as the password of any user name, usually an empty one.
          authorization: `Basic ${Buffer.from(`:${token}`).toString("base64")}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": opts.contentType ?? "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new ServiceError(
        502,
        "azure_error",
        `Azure DevOps request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    // A redirect to the sign-in page comes back as 203 with HTML, not a JSON 401.
    const html = res.headers.get("content-type")?.includes("text/html") ?? false;
    if (res.status === 203 || (html && res.ok)) {
      this.deps.auth.invalidate();
      throw new AzureNotConnectedError(
        "Azure DevOps returned its sign-in page: the personal access token is missing, expired or for another organization.",
      );
    }
    if (res.status === 401 || res.status === 403) {
      this.deps.auth.invalidate();
      throw new AzureNotConnectedError(
        `Azure DevOps refused the personal access token (${res.status}). Create a new one with Code, Build and Work Items (read and write) scopes.`,
      );
    }
    if (res.status === 429 || (res.status === 503 && res.headers.has("retry-after"))) {
      const seconds = Number(res.headers.get("retry-after"));
      throw new AzureRateLimitError(
        Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000),
      );
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new ServiceError(
        res.status === 404 ? 404 : 502,
        res.status === 404 ? "azure_not_found" : "azure_error",
        azureErrorMessage(res.status, detail),
      );
    }
    return (await res.json()) as T;
  }
}

/** Azure's error text, shortened and stripped of markup; never the request's credentials. */
function azureErrorMessage(status: number, body: string): string {
  let message = body;
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === "string") message = parsed.message;
  } catch {
    // HTML or plain text: keep the text below.
  }
  const text = message
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return `Azure DevOps answered ${status}${text ? `: ${text}` : ""}`;
}
