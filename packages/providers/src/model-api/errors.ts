/** Why a model-provider request failed, classified so callers can name the state honestly. */
export type ModelProviderErrorCode =
  | "auth"
  | "not-found"
  | "rate-limited"
  | "unreachable"
  | "timeout"
  | "bad-response"
  | "server"
  | "unsupported";

/**
 * A failed request to a model provider. Messages are for the user and never carry a key, an
 * auth header or a full response body (only a short, redacted excerpt from the provider).
 */
export class ModelProviderError extends Error {
  constructor(
    readonly code: ModelProviderErrorCode,
    message: string,
    readonly opts: { status?: number; cause?: unknown } = {},
  ) {
    super(message);
    this.name = "ModelProviderError";
  }
}

/** One line from a provider's error body, short and stripped of anything key-shaped. */
export function providerMessage(body: string): string {
  const one = body.replace(/\s+/g, " ").trim();
  const redacted = one
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[key]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}/gi, "Bearer [key]")
    .replace(/(api[-_]?key|token)["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{8,}/gi, "$1=[key]");
  return redacted.slice(0, 300);
}
