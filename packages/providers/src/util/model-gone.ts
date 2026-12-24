import { type ErrorKind, MODEL_RETIRED_CODE } from "@codeden/contracts";

/**
 * A model its service has withdrawn, e.g. OpenCode Go's `410 {"type":"ModelDeprecated",
 * "message":"Model x has been deprecated. Use y instead."}`. A deprecation *warning* ("is
 * deprecated and will be removed") does not match: that model still answers.
 */
const RETIRED =
  /\bModelDeprecated\b|\bmodel\b[^\n]{0,120}?\b(?:(?:has been|was) (?:deprecated|retired|discontinued|decommissioned|sunset)|(?:is )?no longer (?:available|supported|offered))\b/i;

/** Whether a failed turn's text says its model was retired for good. */
export function isModelRetired(text: string): boolean {
  return RETIRED.test(text);
}

/**
 * The kind and code of a retired model's failure: an unavailable endpoint, so every path that
 * moves work off a dead model applies, with a code that says retrying it is pointless.
 */
export const MODEL_RETIRED: { kind: ErrorKind; code: string } = {
  kind: "endpoint_unavailable",
  code: MODEL_RETIRED_CODE,
};
