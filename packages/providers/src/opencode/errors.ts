import type { ErrorKind } from "@codeden/contracts";
import { isAccessDenied, isCredentialFailure } from "../util/access-denied";
import { databaseFailure, withDatabaseDetail } from "../util/database-error";
import { isModelRetired, MODEL_RETIRED } from "../util/model-gone";
import { isDatabaseContention } from "./database";
import type { OcError } from "./protocol";

const CONTEXT = /context (window|length)|too long|maximum context|prompt is too long|token limit/i;
const QUOTA = /quota|usage limit|insufficient|billing|credit|exceeded your/i;
/**
 * A model endpoint that is down (not the provider being signed out or the account limited),
 * e.g. `server_error: Upstream request failed: Endpoint is unavailable.` from a free model.
 * Retrying the same endpoint forever never works: it is per model, not whole provider (#2, #39).
 */
const ENDPOINT_DOWN =
  /endpoint (?:is )?unavailable|inference service is overloaded|model is (?:currently )?(?:overloaded|experiencing high demand)/i;
/** OpenCode's error type when the account behind the model is used up: no balance, no plan left. */
const NO_QUOTA = "provider.quota";
const TRANSIENT =
  /overload|unavailable|timeout|timed out|econnreset|connection|network|socket|stream|temporar/i;
/**
 * A Zen (`opencode/`) free model's allowance used up for a while: OpenCode's `FreeLimitGoActiveError`
 * ("Free usage limit reached…", with `retryAfterMs`), or the plain "OpenCode Go is active…" text it
 * printed for Zen free models. It is a rate limit on that model, so it waits like any other, and Go
 * models are unaffected.
 */
const FREE_ALLOWANCE = /FreeLimit|free usage limit|OpenCode Go is active/i;
/** How long a free allowance is waited out when OpenCode doesn't say (`retryAfterMs` absent). */
export const FREE_ALLOWANCE_WAIT_MS = 30 * 60_000;

/** The CodeDen error code of a Zen free-allowance refusal. */
const FREE_ALLOWANCE_CODE = "opencode_free_allowance";

/** The CodeDen error code of an OpenCode error type (`server_error` → `opencode_server_error`). */
export function openCodeErrorCode(type: string): string {
  return `opencode_${type.replace(/[^a-z0-9]+/gi, "_")}`;
}
/** OpenCode's error type when it has no usable model for the session. */
const NO_ROUTE = "provider.no-route";
/** OpenCode's plain "the session's folder doesn't list this model" message. */
const MODEL_UNAVAILABLE = /^Model unavailable: \S+$/;
/** An HTTP status OpenCode gave only in the message: "Request failed: 401", "HTTP 403". */
const STATUS_IN_MESSAGE = /\b(?:request failed|status(?: code)?|http)\W{0,3}([1-5]\d\d)\b/i;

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
  if (FREE_ALLOWANCE.test(`${error.type} ${error.message}`)) {
    return { kind: "usage_limit", retryAt: freeAllowanceRetryAt(error, now) };
  }
  const status = error.status ?? Number(STATUS_IN_MESSAGE.exec(error.message)?.[1] ?? 0);
  const text = `${error.type} ${error.message}`;
  if (isModelRetired(text)) return { kind: MODEL_RETIRED.kind };
  const retryAt =
    typeof error.retryAfterMs === "number" && error.retryAfterMs > 0
      ? new Date(now + error.retryAfterMs).toISOString()
      : undefined;
  // Before sign-in: its message may speak of an account and where to top it up.
  if (status === 402 || error.type === NO_QUOTA) {
    return { kind: "usage_limit", ...(retryAt ? { retryAt } : {}) };
  }
  // A 403 denying this key access to the model is not a missing sign-in (#62): signing
  // in again will not fix it, so it is fatal (setup guidance), not `auth`.
  if (isAccessDenied(status, text)) return { kind: "fatal" };
  if (isCredentialFailure(status, text)) return { kind: "auth" };
  if (CONTEXT.test(text)) return { kind: "context_full" };
  // Quota wording wins over endpoint wording: a 429 waits for its reset on this model
  // instead of walking the list onto other models.
  if (status === 429 && QUOTA.test(text)) {
    return { kind: "usage_limit", ...(retryAt ? { retryAt } : {}) };
  }
  if (ENDPOINT_DOWN.test(text)) return { kind: "endpoint_unavailable" };
  // The agent's own database: contention clears on its own (the server's automatic retry
  // continues this same session, #16), while a full disk or an oversized value only gets
  // worse by retrying - it fails with the real reason instead.
  const database = databaseFailure(error);
  if (database) {
    return database.kind === "full" || database.kind === "too_large"
      ? { kind: "fatal" }
      : { kind: "transient" };
  }
  // The shared database being busy (many sessions, a migration race): it clears on its own,
  // so the server's automatic retry continues this same session (#16).
  if (isDatabaseContention(text)) return { kind: "transient" };
  if (status === 429 || status >= 500 || TRANSIENT.test(text)) return { kind: "transient" };
  return { kind: "fatal" };
}

/** When a Zen free allowance is back: OpenCode's `retryAfterMs` from now, else the default wait. */
function freeAllowanceRetryAt(error: OcError, now: number): string {
  const wait =
    typeof error.retryAfterMs === "number" && error.retryAfterMs > 0
      ? error.retryAfterMs
      : FREE_ALLOWANCE_WAIT_MS;
  return new Date(now + wait).toISOString();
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

/**
 * An OpenCode error as a failed turn outcome. "Model unavailable" says where the model's
 * provider must be set: the session sees the user's global config and the project's own (#643).
 */
export function failure(error: OcError | undefined): TurnOutcome {
  const { kind, retryAt } = classifyOpenCodeError(error);
  const raw = error?.message || "OpenCode turn failed";
  // Keep the wrapper's words and add the real database code, message and statement when it is
  // one: "Failed to execute statement" alone says nothing about what to fix.
  const message = withDatabaseDetail(raw, error);
  const status = error?.status ?? Number(STATUS_IN_MESSAGE.exec(raw)?.[1] ?? 0);
  const accessDenied = error !== undefined && isAccessDenied(status, `${error.type} ${raw}`);
  const freeAllowance = error !== undefined && FREE_ALLOWANCE.test(`${error.type} ${raw}`);
  return {
    type: "failed",
    code: isModelRetired(`${error?.type ?? ""} ${raw}`)
      ? MODEL_RETIRED.code
      : freeAllowance
        ? FREE_ALLOWANCE_CODE
        : error?.type
          ? openCodeErrorCode(error.type)
          : "turn_failed",
    message: freeAllowance
      ? `OpenCode Zen's free allowance is used up; more at ${retryAt ?? "a later time"}`
      : error?.type === NO_ROUTE && MODEL_UNAVAILABLE.test(raw)
        ? `${message}. OpenCode doesn't list it for this session: set its provider in your global OpenCode config or in the project's opencode.json (a file that isn't valid JSON is left out), then use Refresh models in the model picker`
        : accessDenied
          ? `${message}. The signed-in key does not have access to this model: check this model's access for the key in the provider's settings — \`opencode auth login\` will not fix it.`
          : message,
    kind,
    ...(retryAt ? { retryAt } : {}),
  };
}
