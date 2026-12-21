import type {
  AgentEventOf,
  RawEventEnvelope,
  Session,
  Settings,
  Turn,
  Usage,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage, ServiceError } from "../errors";
import type { SessionRepo } from "./repo";

/** How soon to look again when the project's checks are running after a turn (ms). */
export const CHECK_RECHECK_MS = 30_000;
/** Longest single timer (setTimeout's limit); longer waits re-arm. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** What set an auto-compaction off. */
export type AutoCompactTrigger = "threshold" | "idle";

/**
 * Whether the context the provider last reported is at or over `thresholdPercent` of its window.
 * Compared in integers so a boundary share matches exactly. Never when either figure is missing:
 * a share of an unknown window cannot be judged.
 */
export function overThreshold(
  usage: Usage | null | undefined,
  thresholdPercent: number | null | undefined,
): boolean {
  if (thresholdPercent == null) return false;
  const used = usage?.contextTokens;
  const window = usage?.contextWindow;
  if (used === undefined || !window) return false;
  return used * 100 >= thresholdPercent * window;
}

/**
 * Whether the session's reported context has reached its compaction limit. A session in
 * large-context mode answers to `largeContextMaxTokens` alone (the share when that is unset);
 * any other session compacts at its share of the window or its role's token cap, whichever
 * comes first.
 */
export function overLimit(
  session: Pick<Session, "role" | "largeContext">,
  usage: Usage | null | undefined,
  autoCompact: Settings["sessions"]["autoCompact"],
): boolean {
  const used = usage?.contextTokens;
  if (session.largeContext) {
    const cap = autoCompact.largeContextMaxTokens;
    if (cap == null) return overThreshold(usage, autoCompact.thresholdPercent);
    return used !== undefined && used >= cap;
  }
  if (overThreshold(usage, autoCompact.thresholdPercent)) return true;
  const cap = autoCompact.roleMaxTokens?.[session.role];
  return cap != null && used !== undefined && used >= cap;
}

/** Whether any limit is configured for the session, so an idle compaction has one to respect. */
function hasLimit(
  session: Pick<Session, "role" | "largeContext">,
  autoCompact: Settings["sessions"]["autoCompact"],
): boolean {
  if (session.largeContext && autoCompact.largeContextMaxTokens != null) return true;
  return autoCompact.thresholdPercent != null || autoCompact.roleMaxTokens?.[session.role] != null;
}

/** The session's latest root turn, or null when it has none. */
export function lastRootTurn(repo: SessionRepo, session: Session): Turn | null {
  const last = repo.rootTurnIds(session).at(-1);
  return last ? repo.turn(session.id, last) : null;
}

/**
 * Whether CodeDen should compact a session by itself, and for which of its turns. Only an idle
 * session whose last root turn is a completed work turn (never a compaction: one is enough) and
 * that has a conversation to compact qualifies. The `threshold` trigger needs a threshold the
 * reported context has crossed; the `idle` trigger needs an idle wait configured, and then
 * respects the threshold when one is set (with none, any reported context size qualifies: the
 * user asked for idle compaction itself). Pure; the caller adds the live excuses (a message
 * waiting, checks running, an attempt already made for the turn).
 */
export function planAutoCompact(args: {
  session: Session;
  usage: Usage | null | undefined;
  lastTurn: Turn | null;
  autoCompact: Settings["sessions"]["autoCompact"];
  trigger: AutoCompactTrigger;
}): { action: "compact"; turnId: string } | { action: "none" } {
  const { session, usage, lastTurn, autoCompact, trigger } = args;
  if (!session.rootThreadId || !session.resumeToken || session.archivedAt)
    return { action: "none" };
  if (session.status !== "idle") return { action: "none" };
  if (lastTurn?.status !== "completed" || lastTurn.kind === "compact") return { action: "none" };
  if (usage?.contextTokens === undefined) return { action: "none" };
  if (trigger === "threshold") {
    if (!overLimit(session, usage, autoCompact)) return { action: "none" };
  } else {
    if (autoCompact.idleMinutes == null) return { action: "none" };
    // An idle floor, when set, replaces the limits for this trigger: a settled session is
    // worth summarizing well before it would hit its cap mid-work.
    if (autoCompact.idleMinTokens != null) {
      if (usage.contextTokens < autoCompact.idleMinTokens) return { action: "none" };
    } else if (hasLimit(session, autoCompact) && !overLimit(session, usage, autoCompact))
      return { action: "none" };
  }
  return { action: "compact", turnId: lastTurn.id };
}

export interface AutoCompactDeps {
  store: EventStore;
  repo: SessionRepo;
  settings: () => Settings;
  /** Compact a session now ("Compact now", `SessionService.compact`); its cost is a ledger turn. */
  compact: (sessionId: string) => Promise<unknown>;
  /** A message waits for the session or is on its way to it: it takes over from auto-compaction. */
  hasPendingMessage: (sessionId: string) => boolean;
  /** Whether the project's checks are running after the session's last turn. */
  isChecking: (sessionId: string) => boolean;
  now?: () => number;
  /** How long an idle wait of `minutes` is (tests shorten it); default: real minutes. */
  idleMs?: (minutes: number) => number;
  /** How soon to look again while checks run (tests shorten it); default `CHECK_RECHECK_MS`. */
  recheckMs?: number;
  log?: (message: string) => void;
}

interface ArmedTimer {
  turnId: string;
  trigger: AutoCompactTrigger;
  /** When it is due (a wait past the timer limit re-arms until then). */
  due: number;
  timer: NodeJS.Timeout;
}

/**
 * User auto-compaction (`settings.sessions.autoCompact`, §7.1): after a root work turn completes,
 * compact the session when its reported context has crossed the user's threshold share, and —
 * only when the user turned it on — compact a session that then sits idle for the configured
 * wait. Unset, neither fires: the provider's own compaction and the factory's scout-round rule
 * are all that happens, as before. One attempt per turn: a compaction whose context is still over
 * the threshold (or that failed) is not chased until the next work turn completes. A message on
 * its way takes over (its own turn re-evaluates), and checks running after the turn defer the
 * attempt until they finish instead of consuming it.
 */
export class AutoCompact {
  private readonly timers = new Map<string, ArmedTimer>();
  /** The turn each session was last attempted for, so neither trigger fires twice for one turn. */
  private readonly attempted = new Map<string, string>();
  private readonly inFlight = new Set<string>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: AutoCompactDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
    // Idle waits from before a restart: arm what is due (or overdue) from the last turn's end.
    setImmediate(() => {
      if (this.stopped) return;
      for (const session of this.deps.repo.list({ status: ["idle"] })) this.armIdle(session);
    });
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    for (const { timer } of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** Sessions with an idle or deferred attempt armed (tests). */
  pending(): string[] {
    return [...this.timers.keys()];
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId || this.stopped) continue;
      const sessionId = e.sessionId;
      if (e.type === "agent.turn.completed") {
        const event = e.payload as AgentEventOf<"turn.completed">;
        // Deferred twice: past the store notification, and past the checks loop's own deferred
        // turn handling, so a check run it starts is already known when this one is judged.
        setImmediate(() =>
          setImmediate(
            () =>
              void this.afterTurn(sessionId, event).catch((error: unknown) =>
                this.deps.log?.(`auto-compact for ${sessionId}: ${errorMessage(error)}`),
              ),
          ),
        );
      } else if (e.type === "agent.turn.started") {
        // A turn of its own (root thread only) supersedes any armed idle or deferred attempt.
        const event = e.payload as AgentEventOf<"turn.started">;
        const session = this.deps.repo.find(sessionId)?.session;
        if (session?.rootThreadId === event.threadId) this.clearTimer(sessionId);
      }
    }
  }

  private async afterTurn(sessionId: string, event: AgentEventOf<"turn.completed">): Promise<void> {
    if (this.stopped) return;
    const found = this.deps.repo.find(sessionId);
    const session = found?.session;
    if (!session || session.rootThreadId !== event.threadId) return;
    const turn = this.deps.repo.turn(sessionId, event.turnId);
    // A compaction turn never sets another off: it is the attempt itself.
    if (turn?.status !== "completed" || turn.kind === "compact") return;
    const outcome = await this.tryCompact(sessionId, "threshold");
    if (outcome === "attempted" || this.timers.has(sessionId)) return;
    // Not over the threshold (or excused this once): the idle wait may still apply.
    this.armIdle(session);
  }

  /**
   * Arm the idle wait for a session's last completed work turn: reads the settings and the last
   * turn fresh, so a restart scan and a turn completion share one path. No-op when idle
   * compaction is off, the turn was already attempted, or the plan says no.
   */
  private armIdle(session: Session): void {
    if (this.stopped) return;
    const found = this.deps.repo.find(session.id);
    const current = found?.session;
    if (!current) return;
    const { idleMinutes } = this.deps.settings().sessions.autoCompact;
    if (idleMinutes == null) return;
    const turn = lastRootTurn(this.deps.repo, current);
    if (!turn || this.attempted.get(session.id) === turn.id) return;
    const plan = planAutoCompact({
      session: current,
      usage: found?.usage,
      lastTurn: turn,
      autoCompact: this.deps.settings().sessions.autoCompact,
      trigger: "idle",
    });
    if (plan.action !== "compact") return;
    const endedAt = Date.parse(turn.completedAt ?? turn.startedAt);
    const due = (Number.isFinite(endedAt) ? endedAt : this.now()) + this.idleWaitMs(idleMinutes);
    this.schedule(session.id, turn.id, "idle", due);
  }

  private schedule(
    sessionId: string,
    turnId: string,
    trigger: AutoCompactTrigger,
    due: number,
  ): void {
    this.clearTimer(sessionId);
    const wait = Math.max(0, due - this.now());
    const timer = setTimeout(
      () => void this.fire(sessionId, turnId, trigger),
      Math.min(wait, MAX_TIMER_MS),
    );
    timer.unref?.();
    this.timers.set(sessionId, { turnId, trigger, due, timer });
  }

  private clearTimer(sessionId: string): void {
    const armed = this.timers.get(sessionId);
    if (!armed) return;
    clearTimeout(armed.timer);
    this.timers.delete(sessionId);
  }

  private async fire(
    sessionId: string,
    turnId: string,
    trigger: AutoCompactTrigger,
  ): Promise<void> {
    const armed = this.timers.get(sessionId);
    this.timers.delete(sessionId);
    if (this.stopped) return;
    // A wait past the timer limit woke early: re-arm for what is left of it.
    if (armed && armed.due > this.now()) {
      this.schedule(sessionId, turnId, trigger, armed.due);
      return;
    }
    // Superseded by a newer turn (its start clears the timer; this guards a timer already due).
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session || lastRootTurn(this.deps.repo, session)?.id !== turnId) return;
    await this.tryCompact(sessionId, trigger).catch((error: unknown) =>
      this.deps.log?.(`auto-compact for ${sessionId}: ${errorMessage(error)}`),
    );
  }

  /**
   * Compact the session if the plan for its last turn says so and nothing excuses it now.
   * `attempted` when the attempt was spent (started, refused for good, or failed to start),
   * `deferred` when checks are running and a recheck is armed, `skipped` otherwise.
   */
  private async tryCompact(
    sessionId: string,
    trigger: AutoCompactTrigger,
  ): Promise<"attempted" | "deferred" | "skipped"> {
    if (this.stopped || this.inFlight.has(sessionId)) return "skipped";
    const found = this.deps.repo.find(sessionId);
    const session = found?.session;
    if (!session) return "skipped";
    const plan = planAutoCompact({
      session,
      usage: found?.usage,
      lastTurn: lastRootTurn(this.deps.repo, session),
      autoCompact: this.deps.settings().sessions.autoCompact,
      trigger,
    });
    if (plan.action !== "compact") return "skipped";
    if (this.attempted.get(sessionId) === plan.turnId) return "skipped";
    // A message on its way starts the next turn, which re-evaluates for itself.
    if (this.deps.hasPendingMessage(sessionId)) return "skipped";
    if (this.deps.isChecking(sessionId)) {
      this.schedule(sessionId, plan.turnId, trigger, this.now() + this.recheckWaitMs());
      return "deferred";
    }
    this.attempted.set(sessionId, plan.turnId);
    this.inFlight.add(sessionId);
    try {
      this.deps.log?.(
        `auto-compact: compacting session ${sessionId} (${trigger}, ${found?.usage?.contextTokens} tokens)`,
      );
      await this.deps.compact(sessionId);
      return "attempted";
    } catch (error) {
      // Refused because checks or a turn got in first: not spent, look again once they finish.
      if (
        error instanceof ServiceError &&
        (error.code === "checks_running" || error.code === "turn_running")
      ) {
        if (this.attempted.get(sessionId) === plan.turnId) this.attempted.delete(sessionId);
        this.schedule(sessionId, plan.turnId, trigger, this.now() + this.recheckWaitMs());
        return "deferred";
      }
      if (!(error instanceof ServiceError && error.code === "unsupported")) {
        this.deps.log?.(`auto-compact for ${sessionId}: ${errorMessage(error)}`);
      }
      return "attempted";
    } finally {
      this.inFlight.delete(sessionId);
    }
  }

  private idleWaitMs(minutes: number): number {
    return this.deps.idleMs ? this.deps.idleMs(minutes) : minutes * 60_000;
  }

  private recheckWaitMs(): number {
    return this.deps.recheckMs ?? CHECK_RECHECK_MS;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}
