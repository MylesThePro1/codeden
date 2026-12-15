/**
 * 401 vs 403 (#62), shared by the OpenCode, Claude and image classifiers. A 401 (or
 * credential wording: unauthorized, invalid API key) is a sign-in problem signing in
 * again can fix. A 403 that denies access to the model ("model not allowed for this
 * key", "forbidden", permission wording) is not: the signed-in key lacks access to
 * that model, so `auth login` will not fix it and the failure is fatal/setup guidance.
 * A bare 403 with no credential wording follows HTTP: forbidden, not unauthenticated.
 */
const ACCESS_DENIED =
  /not allowed|forbidden|access denied|permission denied|permission_error|permission_denied|no access|does(?:n['’]t| not) have access|not authorized to (?:use|access)|(?:does not|doesn't) have permission|model (?:permission|access)|access to (?:the|this|that) model/i;
const CREDENTIAL =
  /\bunauthori[sz]ed|api[ -]?key|credential|authentication[ _]failed|invalid[^\n]{0,24}key/i;

/** Whether `text` (an error type + message/body) denies access to the model. */
export function isAccessDeniedText(text: string): boolean {
  return ACCESS_DENIED.test(text);
}

/** Whether this failure is a 403 access denial rather than a missing/expired sign-in. */
export function isAccessDenied(status: number | undefined, text: string): boolean {
  if (isAccessDeniedText(text)) return true;
  return status === 403 && !CREDENTIAL.test(text);
}

/** Whether this failure is a sign-in problem (401 / credential wording), access denials aside. */
export function isCredentialFailure(status: number | undefined, text: string): boolean {
  if (isAccessDenied(status, text)) return false;
  return status === 401 || CREDENTIAL.test(text) || /\bauth|oauth/i.test(text);
}
