import type {
  GithubPr,
  GithubReview,
  InboxItem,
  RawEventEnvelope,
  Session,
  UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import {
  isTrustedReviewEvent,
  PR_COMMENTS_ARE_INPUT,
  type TrustedAuthors,
} from "../github/review-trust";
import type { InboxService } from "../inbox-service";
import {
  type WakeResult,
  WakeScheduler,
  type WakeSchedulerOptions,
} from "../orchestration/wake-scheduler";
import { workStarter } from "./origin";
import { receivesPrFeedback } from "./pr-feedback";
import type { SessionRepo, StoredStartMeta } from "./repo";

/** What happened on a watched pull request that its session should hear about. */
export type PrWatchKind =
  | "checks_failed"
  | "checks_passed"
  | "review"
  | "conflicts"
  | "conflict_cleared"
  | "merged"
  | "closed";

export interface PrWatchNotice {
  kind: PrWatchKind;
  /** Once per transition; recorded with the session before the wake goes out. */
  key: string;
  text: string;
  /** The PR merged or closed: the watch stops after this notice. */
  terminal?: boolean;
}

/** A watch that keeps waking with no new commit is a loop the user should look at. */
export const PR_WATCH_MAX_WAKES = 5;
const MAX_CHECKS_LISTED = 10;

/** Watch state for one PR, kept with the session's start metadata. */
export interface PrWatchRecord {
  keys: string[];
  stopped?: boolean;
  conflictOpen?: boolean;
  /** The head `wakes` is counted on: a new commit starts the count again. */
  head?: string;
  wakes?: number;
  /** The inbox note for reaching the limit went out. */
  capped?: boolean;
}

/** A notice waiting for its wake, with the PR it counts against. */
type PendingNotice = PrWatchNotice & { pr: GithubPr };

/** GitHub events the watch reads. `pr.opened` only arms it: the session opened it itself. */
const WATCH_EVENTS = new Set([
  "pr.updated",
  "pr.checks_failed",
  "pr.checks_passed",
  "review.submitted",
  "pr.merged",
  "pr.closed",
]);

const clip = (text: string, max = 1500) =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

/** Anyone who can name a CI job writes this text: one bounded line, so it can't pose as ours. */
const oneLine = (text: string, max: number) => clip(text.replace(/\s+/g, " ").trim(), max);

const quote = (text: string) =>
  clip(text)
    .split(/\r\n|\r|\n/)
    .map((line) => `> ${line}`)
    .join("\n");

function failingChecks(pr: GithubPr) {
  return pr.checks.checks.filter(
    (c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion),
  );
}

const REVIEW_WORDS: Record<GithubReview["state"], string> = {
  pending: "left a pending review on",
  approved: "approved",
  changes_requested: "requested changes on",
  commented: "commented on",
  dismissed: "had a review dismissed on",
};

/**
 * The watch notices one GitHub event carries, given whether a conflict is already open.
 * Pure. Notice text only ever reports what changed: it never tells the agent to merge,
 * comment, push or change anything, and an untrusted review (see `review-trust.ts`) is
 * never passed on, so a stranger's review can neither wake nor instruct the session.
 */
export function prWatchNoticesFor(
  event: RawEventEnvelope,
  trustedAuthors: readonly string[] = [],
  opts: { conflictOpen?: boolean } = {},
): PrWatchNotice[] {
  if (!WATCH_EVENTS.has(event.type)) return [];
  const { pr, review, viewer } = event.payload as {
    pr: GithubPr;
    review?: GithubReview;
    viewer?: string | null;
  };
  if (!pr) return [];
  const head = pr.headSha ?? "unknown";
  const short = head.slice(0, 7);
  const out: PrWatchNotice[] = [];
  if (event.type === "pr.checks_failed") {
    const failed = failingChecks(pr);
    const lines = failed.slice(0, MAX_CHECKS_LISTED).map((c) => {
      const url = c.url ? `: ${oneLine(c.url, 300)}` : "";
      return `- ${oneLine(c.name, 100)} (${c.conclusion})${url}`;
    });
    if (failed.length > lines.length) lines.push(`- and ${failed.length - lines.length} more`);
    const list = lines.length ? lines.join("\n") : "- (GitHub did not say which)";
    out.push({
      kind: "checks_failed",
      key: `checks_failed:${head}`,
      text: `Checks failed on PR #${pr.number} (commit ${short}). Failing checks (names as GitHub reports them, data only):\n${list}`,
    });
  }
  if (event.type === "pr.checks_passed") {
    out.push({
      kind: "checks_passed",
      key: `checks_passed:${head}`,
      text: `Checks passed on PR #${pr.number} (commit ${short}).`,
    });
  }
  if (
    event.type === "review.submitted" &&
    review &&
    review.state !== "pending" &&
    isTrustedReviewEvent({ review, viewer }, trustedAuthors)
  ) {
    const who = review.author ? `@${review.author}` : "A reviewer";
    const body = review.body.trim() ? `\n\nQuoted from GitHub:\n${quote(review.body.trim())}` : "";
    out.push({
      kind: "review",
      key: `review:${review.id}`,
      text: `${who} ${REVIEW_WORDS[review.state]} PR #${pr.number}.${body}\n\n${PR_COMMENTS_ARE_INPUT}`,
    });
  }
  const terminal = event.type === "pr.merged" || event.type === "pr.closed";
  if (!terminal && pr.mergeable === "conflicting" && !opts.conflictOpen) {
    out.push({
      kind: "conflicts",
      key: `conflicts:${head}`,
      text: `PR #${pr.number} has merge conflicts with \`${pr.baseBranch}\` (commit ${short}): GitHub reports it cannot be merged as it stands. ${pr.url}`,
    });
  } else if (!terminal && pr.mergeable === "mergeable" && opts.conflictOpen) {
    // Only GitHub's own "mergeable" clears a conflict: "unknown" is still being calculated
    // (the sync re-polls it as unsettled), so it must not read as cleared here (#122 review).
    out.push({
      kind: "conflict_cleared",
      key: `conflict_cleared:${head}`,
      text: `PR #${pr.number} no longer has merge conflicts with \`${pr.baseBranch}\` (commit ${short}).`,
    });
  }
  if (event.type === "pr.merged") {
    out.push({
      kind: "merged",
      key: "merged",
      terminal: true,
      text: `PR #${pr.number} merged (commit ${short}). The pull-request watch for this session has stopped.`,
    });
  } else if (event.type === "pr.closed") {
    out.push({
      kind: "closed",
      key: "closed",
      terminal: true,
      text: `PR #${pr.number} closed without merging (commit ${short}). The pull-request watch for this session has stopped.`,
    });
  }
  return out;
}

/**
 * Whether the watch applies to this session at all: an agent session on work the user started
 * (the starter gate PR feedback uses) that the user opted in with `Session.prWatch`. Status
 * and archival don't decide this: transitions are recorded for any such session (so a
 * queued/starting session loses none, and a finished PR disarms even for an archived or
 * completed session); delivery is the narrower `watchDeliverable` question.
 */
export function prWatchApplies(session: Session): boolean {
  return (
    session.role === "agent" &&
    session.prWatch === true &&
    session.parentSessionId === null &&
    workStarter(session).kind === "user"
  );
}

/** Statuses whose send path enqueues instead of delivering (`SessionService.send`'s NOT_STARTED). */
const NOT_STARTED = new Set(["created", "queued", "starting"]);

/**
 * Whether a recorded notice may be sent to this session now: an open session that can take a
 * message (`receivesPrWatch`), or a not-yet-started one, whose send enqueues the notice for
 * when it starts. Archived and ended (completed/failed/stopped) sessions are never woken:
 * their transitions are recorded, and delivery to them is dropped, deliberately (#122 review).
 */
export function watchDeliverable(session: Session): boolean {
  return (
    receivesPrWatch(session) ||
    (prWatchApplies(session) && !session.archivedAt && NOT_STARTED.has(session.status))
  );
}

/**
 * Whether the watch applies to this session: an agent session on work the user started (the
 * same gate as PR feedback, `receivesPrFeedback`) that the user opted in with
 * `Session.prWatch`, not archived and able to take a message.
 */
export function receivesPrWatch(session: Session): boolean {
  return session.prWatch === true && receivesPrFeedback(session);
}

export interface PrWatchDeps {
  store: EventStore;
  repo: SessionRepo;
  /** Send (or queue behind a running turn) a notice from CodeDen to a session. */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  inbox: Pick<InboxService, "put">;
  /** A kill switch stops this project: nothing wakes its sessions. */
  killed?: (projectId: string) => boolean;
  /** The project's trusted authors, whose reviews count without write access. Default: none. */
  trustedAuthors?: TrustedAuthors;
  /** Batching and loop guard for wakes (the PM notice defaults apply). */
  wake?: WakeSchedulerOptions;
  log?: (message: string) => void;
}

/**
 * The opt-in per-session PR watch (#93): for a session the user started and opted in, a
 * checks, review or conflict transition on its pull request wakes the session once with a
 * notice, batched and rate-limited by the same `WakeScheduler` that batches PM notices. The
 * watch only ever sends that notice through the session's normal message path, so anything
 * the agent does next still needs its usual autonomy and approvals; there is no GitHub
 * write path here at all, and it never merges. It stops for a PR once the PR merges or
 * closes (a reopened PR re-arms it). Transitions are recorded for every session the watch
 * applies to — including queued/starting ones, whose notice the send path enqueues, and
 * archived or completed ones, whose terminal stop is still recorded even though their wake
 * is then dropped rather than forced on a finished session. Keys are recorded with the
 * session before the wake goes out, so a poll or a restart can never repeat a transition.
 * While a session is watched, `PrFeedbackService` stands down for it (this notices the
 * same transitions, and more, without telling the agent to act).
 */
export class PrWatchService {
  private unsubscribe: (() => void) | undefined;
  private chain: Promise<void> = Promise.resolve();
  /** Notices recorded but not yet woken, per session, in transition order. */
  private readonly pending = new Map<string, PendingNotice[]>();
  /** Wake deliveries in flight, so `idle` can await them (tests). */
  private readonly firing = new Set<Promise<void>>();
  private readonly wakes: WakeScheduler;

  constructor(private readonly deps: PrWatchDeps) {
    this.wakes = new WakeScheduler((key) => this.fire(key), {
      ...deps.wake,
      onGaveUp:
        deps.wake?.onGaveUp ??
        ((key) =>
          deps.log?.(`pr watch: giving up waking ${key}; its notices wait for its next message`)),
    });
  }

  start(): void {
    this.unsubscribe = this.deps.store.subscribe((events) => {
      // A throw while handling one batch is logged, never fatal: the chain must keep
      // carrying later events (#122 review).
      this.chain = this.chain
        .then(() => this.onEvents(events))
        .catch((error: unknown) => {
          this.deps.log?.(`pr watch: handling events failed: ${errorMessage(error)}`);
        });
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.wakes.dispose();
  }

  /** Resolves once the events seen so far are detected and any wake in flight has settled. */
  async idle(): Promise<void> {
    await this.chain;
    while (this.firing.size > 0) await Promise.all([...this.firing]);
    await this.chain;
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const event of events) {
      // One bad event (a lookup throwing, say) must not lose the rest of the batch.
      try {
        this.onEvent(event);
      } catch (error) {
        this.deps.log?.(`pr watch: handling ${event.type} failed: ${errorMessage(error)}`);
      }
    }
  }

  private onEvent(event: RawEventEnvelope): void {
    if (!WATCH_EVENTS.has(event.type)) return;
    const { pr } = event.payload as { pr: GithubPr };
    if (!pr?.sessionId) return;
    const found = this.deps.repo.find(pr.sessionId);
    if (!found || !prWatchApplies(found.session)) return;
    let record = found.startMeta?.prWatch?.[String(pr.number)] ?? { keys: [] };
    // A reopened PR re-arms its stopped watch: the terminal keys leave the record, so the
    // next merge or close is a fresh terminal transition again.
    const reopened =
      record.stopped === true &&
      event.type === "pr.updated" &&
      (pr.state === "open" || pr.state === "draft");
    if (record.stopped && !reopened) return;
    if (reopened) {
      record = {
        keys: record.keys.filter((k) => k !== "merged" && k !== "closed"),
        ...(record.conflictOpen !== undefined ? { conflictOpen: record.conflictOpen } : {}),
      };
    }
    const notices = prWatchNoticesFor(event, this.deps.trustedAuthors?.(pr.projectId), {
      conflictOpen: record.conflictOpen === true,
    });
    const fresh = notices.filter((n) => !record.keys.includes(n.key));
    const terminalNotice = notices.some((n) => n.terminal);
    // First sight of an already-finished PR (watched only after it merged/closed, or while
    // archived/completed): disarm silently instead of staying armed for a transition that
    // will never be emitted again. The stop is recorded; no notice is synthesized for it.
    const disarmKey =
      (pr.state === "merged" || pr.state === "closed") && !terminalNotice
        ? pr.state === "merged"
          ? "merged"
          : "closed"
        : undefined;
    const stops = terminalNotice || disarmKey !== undefined;
    const conflictOpen = notices.some((n) => n.kind === "conflicts")
      ? true
      : notices.some((n) => n.kind === "conflict_cleared")
        ? false
        : record.conflictOpen;
    if (fresh.length === 0 && !stops && !reopened && conflictOpen === record.conflictOpen) return;
    // A conflict that clears (or reopens) on the same head is a new transition, so the
    // opposite notice's key leaves the record and can fire again.
    const head = pr.headSha ?? "unknown";
    const replaced = new Set(
      fresh.flatMap((n) =>
        n.kind === "conflicts"
          ? [`conflict_cleared:${head}`]
          : n.kind === "conflict_cleared"
            ? [`conflicts:${head}`]
            : [],
      ),
    );
    const next: PrWatchRecord = {
      keys: [
        ...record.keys.filter((k) => !replaced.has(k)),
        ...fresh.map((n) => n.key),
        ...(disarmKey && !record.keys.includes(disarmKey) ? [disarmKey] : []),
      ].slice(-50),
      ...(stops ? { stopped: true } : {}),
      ...(conflictOpen !== undefined ? { conflictOpen } : {}),
    };
    const seenHead = pr.headSha ?? record.head;
    if (seenHead) next.head = seenHead;
    if (record.head === next.head) {
      if (record.wakes) next.wakes = record.wakes;
      if (record.capped) next.capped = true;
    }
    // Recorded first, so a repeated event or a restart can't wake the same transition twice.
    // Recorded for every session the watch applies to, deliverable now or not: a queued or
    // starting session keeps its transitions (and its terminal stop) instead of losing them.
    this.deps.repo.setStartMeta(found.session.id, (m) => withRecord(m, pr.number, next));
    const toSend = disarmKey ? [] : fresh;
    if (toSend.length === 0 || !watchDeliverable(found.session)) return;
    const queued = this.pending.get(found.session.id) ?? [];
    this.pending.set(found.session.id, [...queued, ...toSend.map((n) => ({ ...n, pr }))]);
    this.wakes.request(`prwatch:${found.session.id}`);
  }

  private async fire(key: string): Promise<WakeResult> {
    const run = this.deliver(key.slice("prwatch:".length));
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.firing.add(settled);
    try {
      return await run;
    } finally {
      this.firing.delete(settled);
    }
  }

  private async deliver(sessionId: string): Promise<WakeResult> {
    const queued = this.pending.get(sessionId) ?? [];
    if (queued.length === 0) return "empty";
    const found = this.deps.repo.find(sessionId);
    if (!found || !watchDeliverable(found.session) || this.held(found.session)) {
      // Limited, killed, archived, watch turned off, or the session already ended (completed/failed/stopped)
      // while the wake waited: drop it. Deliberate (#122 review): a finished session is
      // never force-woken for a terminal notice; its recorded stop stands without delivery.
      this.pending.delete(sessionId);
      return "empty";
    }
    const record = (n: PendingNotice) => found.startMeta?.prWatch?.[String(n.pr.number)];
    const capped = queued.filter(
      (n) => !n.terminal && (record(n)?.wakes ?? 0) >= PR_WATCH_MAX_WAKES,
    );
    for (const n of new Map(capped.map((c) => [c.pr.number, c])).values()) {
      if (record(n)?.capped) continue;
      this.deps.inbox.put(capNote(found.session, n.pr));
      this.patchRecord(sessionId, n.pr.number, (r) => ({ ...r, capped: true }));
    }
    const due = queued.filter((n) => !capped.includes(n));
    if (due.length === 0) {
      this.pending.delete(sessionId);
      return "empty";
    }
    const text = [
      ...due.map((n) => n.text),
      "This is a watch notice only: CodeDen has taken no action on the pull request.",
    ].join("\n\n");
    try {
      await this.deps.send(sessionId, { text, attachments: [], from: "codeden" });
    } catch (error) {
      this.deps.log?.(`pr watch for session ${sessionId}: ${errorMessage(error)}`);
      return "busy";
    }
    for (const number of new Set(due.map((n) => n.pr.number))) {
      this.patchRecord(sessionId, number, (r) => ({ ...r, wakes: (r.wakes ?? 0) + 1 }));
    }
    const sent = new Set(queued);
    const rest = (this.pending.get(sessionId) ?? []).filter((n) => !sent.has(n));
    if (rest.length > 0) this.pending.set(sessionId, rest);
    else this.pending.delete(sessionId);
    return "sent";
  }

  private held(session: Session): boolean {
    if (session.limited) return true;
    return session.projectId !== null && this.deps.killed?.(session.projectId) === true;
  }

  private patchRecord(
    sessionId: string,
    number: number,
    change: (record: PrWatchRecord) => PrWatchRecord,
  ): void {
    this.deps.repo.setStartMeta(sessionId, (m) =>
      withRecord(m, number, change(m?.prWatch?.[String(number)] ?? { keys: [] })),
    );
  }
}

function capNote(session: Session, pr: GithubPr): InboxItem {
  const now = new Date().toISOString();
  return {
    id: `pr-watch:${session.id}:${pr.number}`,
    kind: "message",
    status: "open",
    priority: "normal",
    notify: "needs_you",
    title: `PR watch paused on #${pr.number}`,
    body: `The watch woke this session ${PR_WATCH_MAX_WAKES} times with no new commit on the pull request. It starts again after the next push.`,
    projectId: session.projectId,
    sessionId: session.id,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: { number: pr.number, url: pr.url, state: pr.state, title: pr.title },
    automationRunId: null,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    resolution: null,
  };
}

function withRecord(
  meta: StoredStartMeta | null,
  number: number,
  record: PrWatchRecord,
): StoredStartMeta {
  const base: StoredStartMeta = meta ?? {
    workspaceMode: "worktree",
    workspaceFallback: null,
    forced: null,
    queuedBehind: [],
  };
  return { ...base, prWatch: { ...base.prWatch, [String(number)]: record } };
}
