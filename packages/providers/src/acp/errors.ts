import type { ErrorKind } from "@codeden/contracts";
import { databaseFailure } from "../util/database-error";
import { isModelRetired, MODEL_RETIRED } from "../util/model-gone";
import { AcpRpcError } from "./rpc";

const AUTH =
  /\bauth|unauthori[sz]ed|not logged in|log ?in required|sign ?in|api key|credential|forbidden/i;
const CONTEXT = /context (window|length)|too long|maximum context|prompt is too long|token limit/i;
const LIMIT =
  /usage limit|rate limit|quota|too many requests|limit reached|exceeded|out of (credits|requests)|payment required|insufficient (balance|credits|funds)|balance is (empty|too low)/i;
/** One model's endpoint being down, not the agent or its account (#2, #39). */
const ENDPOINT_DOWN =
  /endpoint (?:is )?unavailable|inference service is overloaded|model is (?:currently )?(?:overloaded|experiencing high demand)/i;
const TRANSIENT =
  /overload|unavailable|timeout|timed out|econnreset|connection|network|socket|stream|temporar|try again/i;
// An agent's own store being held by another of its processes: it clears on its own (#16).
// The bare "Failed to execute statement" prefix alone is not enough - it needs the cause.
const BUSY =
  /failed to execute statement.*(locked|busy|in use|already exists)|database (table )?is (locked|busy)|sqlite_busy|storage is in use/i;

/** How a turn on an ACP agent ended. */
export type AcpTurnOutcome =
  | { type: "completed"; stopReason?: string }
  | { type: "interrupted"; reason?: "user" | "provider" | "runner_restart" }
  | {
      type: "failed";
      message: string;
      code?: string;
      detail?: string;
      kind?: ErrorKind;
    };

/**
 * Classify a failed prompt (§7.3 `ErrorInfo.kind`) from the agent's JSON-RPC error: auth
 * failures, a full context, usage limits, a model that is down or retired, and transient trouble
 * (the agent exiting, a dropped connection); anything else is fatal. ACP agents report errors as text, so this reads it.
 */
export function classifyAcpError(error: unknown): ErrorKind {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const data = error instanceof AcpRpcError && error.data !== undefined ? safeJson(error.data) : "";
  const text = `${message} ${data}`;
  if (error instanceof AcpRpcError && error.code === -32000 && /exited|not running/.test(message)) {
    return "transient";
  }
  if (isModelRetired(text)) return MODEL_RETIRED.kind;
  if (AUTH.test(text)) return "auth";
  if (CONTEXT.test(text)) return "context_full";
  if (LIMIT.test(text)) return "usage_limit";
  if (ENDPOINT_DOWN.test(text)) return "endpoint_unavailable";
  // The agent's own store: contention clears on its own, a full disk or an oversized
  // value does not (#16).
  const database = databaseFailure(error);
  if (database) {
    return database.kind === "full" || database.kind === "too_large" ? "fatal" : "transient";
  }
  if (BUSY.test(text)) return "transient";
  if (TRANSIENT.test(text)) return "transient";
  return "fatal";
}

/** A failed prompt as a turn outcome. */
export function failedPrompt(error: unknown, label: string): AcpTurnOutcome {
  const message = error instanceof Error ? error.message : String(error);
  const data =
    error instanceof AcpRpcError && error.data !== undefined ? safeJson(error.data) : undefined;
  return {
    type: "failed",
    code: isModelRetired(`${message} ${data ?? ""}`) ? MODEL_RETIRED.code : "prompt_failed",
    message: message || `${label} turn failed`,
    kind: classifyAcpError(error),
    ...(data ? { detail: data.slice(0, 2000) } : {}),
  };
}

/** The agent process exited: the turn fails as transient, and the next message resumes. */
export function exitedOutcome(label: string, code: number | null, stderr: string): AcpTurnOutcome {
  return {
    type: "failed",
    code: "provider_exited",
    kind: "transient",
    message: `${label} exited (code ${code ?? "unknown"})`,
    ...(stderr ? { detail: stderr.slice(-2000) } : {}),
  };
}

/** A notice for a turn the agent cut short at a limit, if it did. */
export function stopNotice(stopReason: string | undefined, label: string): string | undefined {
  if (stopReason === "max_tokens") return `${label} stopped: the response hit its token limit.`;
  if (stopReason === "max_turn_requests")
    return `${label} stopped: the turn hit its request limit.`;
  return undefined;
}

/** A `session/prompt` stop reason as a turn outcome. */
export function stopOutcome(stopReason: string | undefined, label: string): AcpTurnOutcome {
  switch (stopReason) {
    case "cancelled":
      return { type: "interrupted", reason: "user" };
    case "refusal":
      return {
        type: "failed",
        code: "refusal",
        message: `${label} refused to continue this turn.`,
        kind: "fatal",
      };
    default:
      return { type: "completed", stopReason: stopReason || "end_turn" };
  }
}

function safeJson(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return "";
  }
}
