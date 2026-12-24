import {
  type FactoryItem,
  MODEL_RETIRED_CODE,
  MODEL_RETIRED_SKIP_MS,
  type Session,
} from "@codeden/contracts";
import type { InboxService } from "../inbox-service";
import type { SessionRepo } from "../sessions/repo";
import { unansweredStartAt } from "../sessions/unanswered-start";
import { PROVIDER_FAILURE_BACKOFF_MS, type ProviderCause, type Unavailable } from "./availability";

/**
 * A factory session that failed because of its provider rather than its work (§10.1, Provider
 * availability): the provider's usage limit, a sign-in problem, a CLI too old to run, or a
 * session that never started. Read from the error kind the provider adapters give a failed
 * turn, or a refused open (`Session.startError`). A start the runner left unanswered isn't one.
 */

/** Nudge key prefix: this item's reviews skip the provider until the stored time. */
const SKIP = "reviewer_skip_";
/** Nudge key prefix counting an item's reviewer restarts after provider failures. */
const PROVIDER_FAILED = "reviewer_provider_failed_";
/** Provider failures in a row after which a dead reviewer counts as an ordinary failure. */
export const MAX_PROVIDER_RESTARTS = 5;
/**
 * A start that failed for a reason the provider didn't classify: it may be the item's own (its
 * worktree), so only that item's reviews skip the provider.
 */
const FAILING_TO_START = "failing to start";
/** A refused open the provider classified as `setup`: its CLI is older than CodeDen runs. */
const TOO_OLD = "too old to run (update it)";
/** Its login needs the user (`auth`): backed off until the login changes, not for a while. */
const NOT_SIGNED_IN: ProviderCause = { reason: "not signed in", until: null, signin: true };

/**
 * Which model a failure backs off (`ProviderCause.model`): a usage limit is that model's
 * alone (the session's model then), so another model of the provider can still take work.
 * A sign-in failure is scoped to the sub-provider a slash model names (`openai/gpt-…` needs
 * OpenAI's login; `anthropic/…` models on the same provider keep working) and is the whole
 * provider's when the model names none (a CLI's own login), as a CLI too old is.
 */
function subProviderOf(model: string | null): string | null {
  const sub = model?.split("/")[0];
  return sub && model?.includes("/") ? sub : null;
}

/** Whether the failure keeps all new factory work off the provider, not just the item's reviews. */
export function providerWide(cause: Unavailable): boolean {
  return cause.reason !== FAILING_TO_START;
}

/**
 * Why `s` failed because of its provider, or null when it didn't (or didn't fail). A session
 * that could not start has the runner's report of the refused open (`startError`, with the
 * provider's classification: `setup` for a CLI too old to run, `auth` for one not signed in),
 * or the launcher's `run_failed` inbox item keyed `start`. A start the runner didn't answer (a
 * timeout or a lost connection under load) is no failure of the provider (`late-start.ts`).
 */
export function providerFailure(
  repo: SessionRepo,
  inbox: Pick<InboxService, "find">,
  s: Session,
): ProviderCause | null {
  if (s.status !== "failed" && s.status !== "idle") return null;
  const last = repo.rootTurnIds(s).at(-1);
  if (!last) {
    if (s.status !== "failed") return null;
    if (s.startError?.kind === "setup") return { reason: TOO_OLD, until: null };
    if (s.startError?.kind === "auth") return { ...NOT_SIGNED_IN, model: subProviderOf(s.model) };
    if (unansweredStartAt(repo, s)) return null;
    const notStarted = s.startError || inbox.find(`inbox:${s.id}:start`);
    return notStarted ? { reason: FAILING_TO_START, until: null } : null;
  }
  const turn = repo.turn(s.id, last);
  if (turn?.status !== "failed" || !turn.error) return null;
  if (turn.error.kind === "usage_limit") {
    return {
      reason: "at its usage limit",
      until: turn.error.retryAt ?? null,
      model: s.model ?? null,
    };
  }
  if (turn.error.kind === "auth") return { ...NOT_SIGNED_IN, model: subProviderOf(s.model) };
  if (turn.error.code === MODEL_RETIRED_CODE) {
    const failedAt = Date.parse(turn.completedAt ?? turn.startedAt);
    return {
      reason: "retired by its service",
      until: new Date(failedAt + MODEL_RETIRED_SKIP_MS).toISOString(),
      model: s.model ?? null,
      modelOnly: true,
    };
  }
  // A dead model endpoint (§7.3, #39) is that model's, not the provider's: back it off by
  // model so the factory's builder/reviewer lists move to the next one.
  if (turn.error.kind === "endpoint_unavailable")
    return {
      reason: "endpoint unavailable",
      until: null,
      model: s.model ?? null,
      modelOnly: true,
    };
  return null;
}

/** How many reviewers of the item failed because of their provider so far. */
export function providerRestarts(item: FactoryItem): number {
  let n = 0;
  while (item.nudges[`${PROVIDER_FAILED}${n + 1}`]) n++;
  return n;
}

/**
 * The nudges after a reviewer on `provider` failed because of it: the item's next reviewer
 * skips that provider until `until` (or a while), and the failure is counted. Null: only
 * counted, as one model's own failure leaves the provider's other models to review.
 */
export function skipProvider(
  nudges: FactoryItem["nudges"],
  provider: string | null,
  until: string | null,
  now: Date,
): FactoryItem["nudges"] {
  const skipUntil =
    until && Date.parse(until) > now.getTime()
      ? until
      : new Date(now.getTime() + PROVIDER_FAILURE_BACKOFF_MS).toISOString();
  const n = providerRestarts({ nudges } as FactoryItem);
  return {
    ...nudges,
    ...(provider ? { [`${SKIP}${provider}`]: skipUntil } : {}),
    [`${PROVIDER_FAILED}${n + 1}`]: now.toISOString(),
  };
}

/** Providers this item's reviews skip right now, with until when. */
export function skippedProviders(
  item: FactoryItem,
  now: Date,
): Array<{ provider: string } & Unavailable> {
  return Object.entries(item.nudges).flatMap(([key, until]) =>
    key.startsWith(SKIP) && Date.parse(until) > now.getTime()
      ? [{ provider: key.slice(SKIP.length), reason: "failing to run reviews", until }]
      : [],
  );
}
