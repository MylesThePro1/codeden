/**
 * The login or model-access problem a failed model call's HTTP status and error text describe,
 * if any. `auth` is about the credentials themselves (missing, invalid, expired); `model_access`
 * is the account or key not being allowed to use the model. Signing in again fixes the first and
 * never the second (issue #62).
 */
export type AccessFailure = "auth" | "model_access";

/** Wording about the credential itself, which wins over model-access wording. */
const CREDENTIALS =
  /\bauth(?:entication|enticated|orization)?\b|unauthori[sz]ed|api key|credential|invalid key|key (?:is )?(?:invalid|expired|revoked)|expired|sign ?in|log ?in/i;

/** Wording about the model or the account's access to it, not the login. */
const MODEL_ACCESS =
  /not allowed|forbidden|not authori[sz]ed|no access|access denied|permission|doesn't have access|does not have access|not enabled|entitle/i;

/**
 * The access failure `status` and `text` describe, or undefined when they describe neither.
 * A bare 403 stays `auth`: when nothing says what was refused, signing in is still the only
 * thing the user can try.
 */
export function accessFailure(status: number | undefined, text: string): AccessFailure | undefined {
  if (status === 401) return "auth";
  const modelAccess = MODEL_ACCESS.test(text);
  if (status === 403 && modelAccess && !CREDENTIALS.test(text)) return "model_access";
  if (CREDENTIALS.test(text)) return "auth";
  if (status === 403) return modelAccess ? "model_access" : "auth";
  return undefined;
}

/** What to do about a model-access refusal, added to its error message. */
export const MODEL_ACCESS_HINT =
  "The provider doesn't give this account or key access to the model: pick another model, or check the model's access in the provider's settings";
