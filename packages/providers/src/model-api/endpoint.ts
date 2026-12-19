import type { ModelProviderAuthHeader, ModelProviderKind } from "@codeden/contracts";
import { ModelProviderError, providerMessage } from "./errors";

/** A model endpoint a preset describes: where it is, how it authenticates, how to reach it. */
export interface ModelEndpoint {
  kind: ModelProviderKind;
  baseUrl: string;
  /** The key itself, held in memory for one request; never logged or stored. */
  apiKey?: string;
  authHeader?: ModelProviderAuthHeader;
  /** Extra non-secret headers (a proxy's own header, an Azure API version). */
  headers?: Record<string, string>;
  /** Injected in tests; the platform fetch by default. */
  fetch?: typeof fetch;
  /** One request's deadline. Discovery is short; a streamed turn can be longer. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export const DEFAULT_DISCOVERY_TIMEOUT_MS = 10_000;
export const DEFAULT_STREAM_TIMEOUT_MS = 120_000;

/**
 * One request URL: the base URL plus `path`, with the kind's version segment added when the
 * base has no path (`https://api.openai.com` → `…/v1/models`, a local server → `…/v1/models`).
 * The base's query is kept (an Azure `api-version`, a proxy's own parameter); its hash is not.
 */
export function apiUrl(endpoint: Pick<ModelEndpoint, "kind" | "baseUrl">, path = ""): URL {
  const suffix = endpoint.kind === "gemini-native" ? "/v1beta" : "/v1";
  let url: URL;
  try {
    url = new URL(endpoint.baseUrl);
  } catch {
    throw new ModelProviderError("unsupported", "The provider URL is not a valid URL");
  }
  const base = url.pathname.replace(/\/+$/, "") || suffix;
  url.pathname = `${base}${path}`;
  url.hash = "";
  return url;
}

/** The API root as a string, without its trailing slash. */
export function apiBase(endpoint: Pick<ModelEndpoint, "kind" | "baseUrl">): string {
  return apiUrl(endpoint).toString().replace(/\/+$/, "");
}

/** Headers for one request: the key in the header the preset chose, plus its fixed extras. */
export function authHeaders(endpoint: ModelEndpoint): Record<string, string> {
  const headers: Record<string, string> = { ...endpoint.headers };
  if (!endpoint.apiKey) return headers;
  if (endpoint.kind === "gemini-native") {
    headers["x-goog-api-key"] = endpoint.apiKey;
    return headers;
  }
  if (endpoint.kind === "anthropic-native") {
    headers["x-api-key"] = endpoint.apiKey;
    headers["anthropic-version"] ??= "2023-06-01";
    return headers;
  }
  const header = endpoint.authHeader ?? "authorization-bearer";
  if (header === "x-api-key") headers["x-api-key"] = endpoint.apiKey;
  else if (header === "api-key") headers["api-key"] = endpoint.apiKey;
  else headers.authorization = `Bearer ${endpoint.apiKey}`;
  return headers;
}

/** A deadline that combines the endpoint's own signal with its timeout. */
export function requestSignal(
  endpoint: ModelEndpoint,
  timeoutMs: number,
): { signal: AbortSignal; done: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const outer = endpoint.signal;
  const onAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    },
    timedOut: () => timedOut,
  };
}

/** A failed HTTP response as a named error; the body excerpt is short and redacted. */
export async function httpError(response: Response, what: string): Promise<ModelProviderError> {
  const status = response.status;
  let body = "";
  try {
    body = (await response.text()).slice(0, 2000);
  } catch {
    // No body to read.
  }
  const detail = providerMessage(body);
  const suffix = detail ? `: ${detail}` : "";
  if (status === 401 || status === 403)
    return new ModelProviderError("auth", `${what} needs a valid API key (${status})${suffix}`, {
      status,
    });
  if (status === 404)
    return new ModelProviderError("not-found", `${what} has no such endpoint (404)${suffix}`, {
      status,
    });
  if (status === 429)
    return new ModelProviderError(
      "rate-limited",
      `${what} is rate-limited right now (429)${suffix}`,
      { status },
    );
  if (status >= 500)
    return new ModelProviderError("server", `${what} failed on the provider (${status})${suffix}`, {
      status,
    });
  return new ModelProviderError("bad-response", `${what} failed (${status})${suffix}`, { status });
}

/** fetch with the endpoint's transport, mapping network failures and timeouts to named errors. */
export async function request(
  endpoint: ModelEndpoint,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const fetchImpl = endpoint.fetch ?? fetch;
  const timeoutMs = init.timeoutMs ?? endpoint.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
  const { signal, done, timedOut } = requestSignal(endpoint, timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal });
  } catch (error) {
    if (timedOut())
      throw new ModelProviderError(
        "timeout",
        `The provider did not answer within ${Math.round(timeoutMs / 1000)} s`,
        { cause: error },
      );
    if (signal.aborted)
      throw new ModelProviderError("unreachable", "The request was cancelled", { cause: error });
    throw new ModelProviderError("unreachable", "The provider could not be reached", {
      cause: error,
    });
  } finally {
    done();
  }
}
