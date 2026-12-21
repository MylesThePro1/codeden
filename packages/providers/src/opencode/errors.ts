import type { ErrorKind } from "@codeden/contracts";
import { accessFailure, MODEL_ACCESS_HINT } from "../util/http-error";
import { isDatabaseContention } from "./database";
import type { OcError } from "./protocol";

const CONTEXT = /context (window|length)|too long|maximum context|prompt is too long|token limit/i;
const QUOTA = /quota|usage limit|insufficient|billing|credit|exceeded your/i;
/**
 * A model endpoint that is down (not the provider being signed out or the account limited),
 * e.g. `server_error: Upstream request failed: Endpoint is unavailable.` from a free model.
 * Retrying the same endpoint forever never works: it is per model, not whole provider (#2, #39).
 */
const ENDPOINT_DOWN = /endpoint (?:is )?unavailable/i;
const TRANSIENT =
  /overload|unavailable|timeout|timed out|econnreset|connection|network|socket|stream|temporar/i;
/** OpenCode's error type when it has no usable model for the session. */
const NO_ROUTE = "provider.no-route";
/** OpenCode's plain "the session's folder doesn't list this model" message. */
const MODEL_UNAVAILABLE = /^Model unavailable: \S+$/;
/** An HTTP status OpenCode gave only in the message: "Request failed: 401", "HTTP 403". */
const STATUS_IN_MESSAGE = /\b(?:request failed|status(?: code)?|http)\W{0,3}([1-5]\d\d)\b/i;

/** The HTTP status of a failed model call, in OpenCode's own field or only in the message. */
function httpStatus(error: OcError): number | undefined {
  if (typeof error.status === "number") return error.status;
  const inMessage = Number(STATUS_IN_MESSAGE.exec(error.message)?.[1]);
  return inMessage || undefined;
}

/**
 * Classify a failed OpenCode turn (§7.3 `ErrorInfo.kind`) from its structured error: the HTTP
 * status of the model call when there was one (in its own field, or only in the message), its
 * type and its message. `retryAt` is set for a usage limit when OpenCode said how long to wait.
 */
export function classifyOpenCodeError(
  error: OcError | undefined,
  now = Date.now(),
): { kind: ErrorKind; retryAt?: string } {
  if (!error) return { kind: "fatal" };
  // A model, variant or provider OpenCode can't use ("Model unavailable: x/y"): config, not load.
  if (error.type === NO_ROUTE) return { kind: "fatal" };
  const status = httpStatus(error);
  const text = `${error.type} ${error.message}`;
  // A 403 that names the model or a permission is access, not a login: `opencode auth login`
  // can't fix it, and backing the provider off until its login changes never ends (#62).
  if (accessFailure(status, error.message) === "model_access") return { kind: "fatal" };
  if (status === 401 || status === 403 || /\bauth|unauthori[sz]ed|api key|credential/i.test(text)) {
    return { kind: "auth" };
  }
  if (CONTEXT.test(text)) return { kind: "context_full" };
  const retryAt =
    typeof error.retryAfterMs === "number" && error.retryAfterMs > 0
      ? new Date(now + error.retryAfterMs).toISOString()
      : undefined;
  // Quota wording wins over endpoint wording: a 429 waits for its reset on this model
  // instead of walking the list onto other models.
  if (status === 429 && QUOTA.test(text)) {
    return { kind: "usage_limit", ...(retryAt ? { retryAt } : {}) };
  }
  if (ENDPOINT_DOWN.test(text)) return { kind: "endpoint_unavailable" };
  // The shared database being busy (many sessions, a migration race): it clears on its own,
  // so the server's automatic retry continues this same session (#16).
  if (isDatabaseContention(text)) return { kind: "transient" };
  if (status === 429 || (status !== undefined && status >= 500) || TRANSIENT.test(text)) {
    return { kind: "transient" };
  }
  return { kind: "fatal" };
}

/** How a CodeDen turn on OpenCode ended. */
export type TurnOutcome =
  | { type: "completed" }
  | { type: "interrupted"; reason?: "user" | "provider" | "runner_restart" }
  | {
      type: "failed";
      message: string;
      code?: string;
      detail?: string;
      kind?: ErrorKind;
      retryAt?: string;
    };

/** The failed turn's message, with what to do about the failures CodeDen can explain. */
function failureMessage(error: OcError | undefined, message: string): string {
  if (!error) return message;
  if (accessFailure(httpStatus(error), error.message) === "model_access") {
    return `${message}. ${MODEL_ACCESS_HINT}`;
  }
  if (error.type === NO_ROUTE && MODEL_UNAVAILABLE.test(message)) {
    return `${message}. OpenCode doesn't list it for this session: set its provider in your global OpenCode config or in the project's opencode.json (a file that isn't valid JSON is left out), then use Refresh models in the model picker`;
  }
  return message;
}

/**
 * An OpenCode error as a failed turn outcome. "Model unavailable" says where the model's
 * provider must be set: the session sees the user's global config and the project's own (#643).
 */
export function failure(error: OcError | undefined): TurnOutcome {
  const { kind, retryAt } = classifyOpenCodeError(error);
  const message = error?.message || "OpenCode turn failed";
  return {
    type: "failed",
    code: error?.type ? `opencode_${error.type.replace(/[^a-z0-9]+/gi, "_")}` : "turn_failed",
    message: failureMessage(error, message),
    kind,
    ...(retryAt ? { retryAt } : {}),
  };
}
