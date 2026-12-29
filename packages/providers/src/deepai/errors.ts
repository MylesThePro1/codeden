import type { ErrorKind } from "@codeden/contracts";
import { isModelRetired, MODEL_RETIRED } from "../util/model-gone";

const AUTH =
  /\bauth|unauthori[sz]ed|not logged in|log ?in required|sign ?in|api key|credential|forbidden/i;
const CONTEXT = /context (window|length)|too long|maximum context|prompt is too long|token limit/i;
const LIMIT =
  /usage limit|rate limit|quota|too many requests|limit reached|exceeded|out of (credits|requests)|payment required|insufficient (balance|credits|funds)|balance is (empty|too low)/i;
/**
 * One model's endpoint being down or refusing requests (#658), not the agent or its account:
 * the service is overloaded, a model is busy, or a model rejects the request outright.
 * Retrying the same model forever never works — the switcher's bounded retries carry the
 * backoff and then model health benches it and the work moves to the next model.
 */
const ENDPOINT_DOWN =
  /endpoint (?:is )?unavailable|inference service is overloaded|\bmodel\b[^\n]{0,120}\bis (?:currently )?(?:overloaded|busy|experiencing high demand)|\brejected by (?:the )?\bmodel\b|\bmodel\b[^\n]{0,120}\breject(?:ed|ing)\b/i;
/** A bare HTTP 5xx from the service: failed upstream, worth a retry with backoff. */
const HTTP_5XX = /\b5\d{2}\b/;
const TRANSIENT =
  /overload|unavailable|timeout|timed out|econnreset|connection|network|socket|temporar|try again|\bbusy\b/i;

/**
 * How a failed DeepAI turn is classified (`ErrorInfo.kind`): a model that is gone or refuses
 * requests is a dead endpoint, an overloaded or busy endpoint gets the switcher's bounded
 * retries with backoff before it is benched, a plain 5xx or dropped connection retries with
 * backoff, and anything else is fatal — retrying the same turn won't help.
 */
export function deepaiFailure(text: string): { kind: ErrorKind; code?: string } {
  if (isModelRetired(text)) return MODEL_RETIRED;
  if (AUTH.test(text)) return { kind: "auth" };
  if (CONTEXT.test(text)) return { kind: "context_full" };
  if (LIMIT.test(text)) return { kind: "usage_limit" };
  if (ENDPOINT_DOWN.test(text)) return { kind: "endpoint_unavailable" };
  if (HTTP_5XX.test(text) || TRANSIENT.test(text)) return { kind: "transient" };
  return { kind: "fatal" };
}
