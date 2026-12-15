import type {
  GithubPr,
  GithubReview,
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
import {
  type WakeResult,
  WakeScheduler,
  type WakeSchedulerOptions,
} from "../orchestration/wake-scheduler";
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

/** Watch state for one PR, kept with the session's start metadata. */
export interface PrWatchRecord {
  keys: string[];
  stopped?: boolean;
  conflictOpen?: boolean;
}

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
    const list = failed.length
      ? failed.map((c) => `- ${c.name} (${c.conclusion})${c.url ? `: ${c.url}` : ""}`).join("\n")
      : "- (GitHub did not say which)";
    out.push({
      kind: "checks_failed",
      key: `checks_failed:${head}`,
      text: `Checks failed on PR #${pr.number} (commit ${short}). Failing checks:\n${list}`,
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
    const body = review.body.trim() ? `\n\n${clip(review.body.trim())}` : "";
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
  } else if (!terminal && pr.mergeable !== "conflicting" && opts.conflictOpen) {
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
 * closes, and for a session once it is archived or its last state can't take a message.
 * Keys are recorded with the session before the wake goes out, so a poll or a restart can
 * never repeat a transition. While a session is watched, `PrFeedbackService` stands down
 * for it (this notices the same transitions, and more, without telling the agent to act).
 */
export class PrWatchService {
  private unsubscribe: (() => void) | undefined;
  private chain: Promise<void> = Promise.resolve();
  /** Notices recorded but not yet woken, per session, in transition order. */
  private readonly pending = new Map<string, PrWatchNotice[]>();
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
      this.chain = this.chain.then(() => this.onEvents(events));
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
      if (!WATCH_EVENTS.has(event.type)) continue;
      const { pr } = event.payload as { pr: GithubPr };
      if (!pr?.sessionId) continue;
      const found = this.deps.repo.find(pr.sessionId);
      if (!found || !receivesPrWatch(found.session)) continue;
      const record = found.startMeta?.prWatch?.[String(pr.number)] ?? { keys: [] };
      if (record.stopped) continue;
      const notices = prWatchNoticesFor(event, this.deps.trustedAuthors?.(pr.projectId), {
        conflictOpen: record.conflictOpen === true,
      });
      const fresh = notices.filter((n) => !record.keys.includes(n.key));
      const terminal = notices.some((n) => n.terminal);
      const conflictOpen = notices.some((n) => n.kind === "conflicts")
        ? true
        : notices.some((n) => n.kind === "conflict_cleared")
          ? false
          : record.conflictOpen;
      if (fresh.length === 0 && !terminal && conflictOpen === record.conflictOpen) continue;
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
        keys: [...record.keys.filter((k) => !replaced.has(k)), ...fresh.map((n) => n.key)].slice(
          -50,
        ),
        ...(terminal ? { stopped: true } : {}),
        ...(conflictOpen !== undefined ? { conflictOpen } : {}),
      };
      // Recorded first, so a repeated event or a restart can't wake the same transition twice.
      this.deps.repo.setStartMeta(found.session.id, (m) => withRecord(m, pr.number, next));
      if (fresh.length === 0) continue;
      const queued = this.pending.get(found.session.id) ?? [];
      this.pending.set(found.session.id, [...queued, ...fresh]);
      this.wakes.request(`prwatch:${found.session.id}`);
    }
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
    if (!found || !receivesPrWatch(found.session)) {
      // Archived, watch turned off, or the session ended while the wake waited: drop it.
      this.pending.delete(sessionId);
      return "empty";
    }
    const text = [
      ...queued.map((n) => n.text),
      "This is a watch notice only: CodeDen has taken no action on the pull request.",
    ].join("\n\n");
    try {
      await this.deps.send(sessionId, { text, attachments: [], from: "codeden" });
    } catch (error) {
      this.deps.log?.(`pr watch for session ${sessionId}: ${errorMessage(error)}`);
      return "busy";
    }
    const sent = new Set(queued);
    const rest = (this.pending.get(sessionId) ?? []).filter((n) => !sent.has(n));
    if (rest.length > 0) this.pending.set(sessionId, rest);
    else this.pending.delete(sessionId);
    return "sent";
  }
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
