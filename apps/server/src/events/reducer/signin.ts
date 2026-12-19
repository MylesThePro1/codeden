import { type ErrorInfo, type InboxItem, inboxAttempts, type Session } from "@codeden/contracts";
import { isFactorySession } from "../../services/factory/starter";
import { providerLoginCommand } from "../../services/setup/tool-lookup";
import type { Draft } from "./draft";
import { closeInbox } from "./items";

/**
 * A provider's sign-in item (§10.1, Provider availability). A session that fails because its
 * provider's login needs the user (error kind `auth`: a turn refused with a 401, an open
 * refused as signed out) raises one item per provider instead of a `run_failed` one, so the
 * user sees "OpenCode isn't signed in (openai/gpt-5.5): run `opencode auth login`" once.
 * A factory session then fails (the factory starts the work again on another provider and
 * keeps new work off this one until its login changes); an ordinary session stays usable.
 * A later failure updates the item (one more attempt, the latest error); one after it closed
 * opens it again. It closes by itself when a session on the provider completes a turn.
 */

/** Names for the item's text (the runner's provider list isn't known to the reducer). */
const NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  cursor: "Cursor",
  antigravity: "Antigravity CLI",
  fx: "fx",
  grok: "Grok Build",
  pi: "Pi",
};

/** The id of a provider's sign-in item: one per provider. */
export function signinInboxId(provider: string): string {
  return `inbox:provider-signin:${provider}`;
}

/** Whether `error` is a sign-in failure, which raises the provider's one item. */
export function isSigninFailure(error: ErrorInfo | undefined): boolean {
  return error?.kind === "auth";
}

/** Whether `error` is a factory session's sign-in failure (its session fails, see above). */
export function isFactorySigninFailure(session: Session, error: ErrorInfo | undefined): boolean {
  return isSigninFailure(error) && isFactorySession(session);
}

/** The item's title and body for a sign-in failure of `session`. */
function signinText(session: Session, message: string): Pick<InboxItem, "title" | "body"> {
  const name = NAMES[session.provider] ?? session.provider;
  const command = providerLoginCommand(session.provider);
  const model = session.model ? ` (${session.model})` : "";
  // A slash model ("openai/gpt-…") names the sub-provider whose login failed; only its models
  // are skipped, not the whole provider's (see `providerFailure`'s sub-provider scope).
  const sub = session.model?.includes("/") ? session.model.split("/")[0] : undefined;
  const what = isFactorySession(session)
    ? `New factory work skips ${sub ? `${sub} models on ${name}` : name} until its login changes; after signing in, press Check now on the factory panel to use it again at once — Check now clears this even when detection still shows the same login.`
    : `Sessions on ${sub ? `${sub} models of ${name}` : name} keep their work and wait: after signing in, send a message and the session continues where it stopped.`;
  return {
    title: `${name} isn't signed in${model}${command ? `: run \`${command}\`` : ""}`,
    body: [
      `${isFactorySession(session) ? "A factory session" : "A session"} on ${name} failed to sign in: ${message}.`,
      what,
    ].join(" "),
  };
}

/** A session failed to sign in: raise or update its provider's one item. */
export function signinFailed(d: Draft, session: Session, message: string, ts: string): void {
  const existing = d.getInbox(signinInboxId(session.provider));
  const text = signinText(session, message.replace(/\.$/, ""));
  if (existing?.status === "open") {
    d.putInbox({ ...existing, ...text, attempts: inboxAttempts(existing) + 1, updatedAt: ts });
    return;
  }
  d.putInbox({
    id: signinInboxId(session.provider),
    kind: "message",
    status: "open",
    priority: "normal",
    // Only the user can sign in again.
    notify: "needs_you",
    ...text,
    projectId: session.projectId,
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    // One that closed opens again and counts on.
    attempts: existing ? inboxAttempts(existing) + 1 : 1,
    createdAt: existing?.createdAt ?? ts,
    updatedAt: ts,
    resolvedAt: null,
    resolution: null,
  });
}

/** A session on the provider completed a turn: its sign-in item, if open, closes. */
export function signinWorks(d: Draft, session: Session, ts: string): void {
  const open = d.getInbox(signinInboxId(session.provider));
  if (open?.status !== "open") return;
  const name = NAMES[session.provider] ?? session.provider;
  d.putInbox(closeInbox(open, "resolved", { by: "codeden", note: `${name} works again` }, ts));
}
