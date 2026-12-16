import {
  agentEventToNewEvent,
  type ErrorInfo,
  type LimitedAction,
  type ProviderInfo,
  type RawEventEnvelope,
  type Session,
  type SessionLimited as SessionLimitedState,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { conflict, errorMessage } from "../errors";
import { type Unavailable, unavailableText } from "../factory/availability";
import type { ProjectService } from "../projects/project-service";
import { modelAllowed, modelDisplayName } from "../providers/model-data-policy";
import { continueMessage, inAbout, USAGE_LIMIT_MARGIN_MS } from "./auto-retry";
import type { SessionRepo } from "./repo";

/** How often a limited session with no known reset re-checks whether it may resume. */
export const LIMITED_POLL_MS = 5 * 60_000;
/** Longest single timer (setTimeout's limit); longer waits re-arm. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Why automatic retry stopped and the session became Limited (#89), as `AutoRetry` decided. */
export type LimitedCause = "exhausted" | "disabled" | "no_reset" | "endpoint";

/** What `AutoRetry` hands over when it gives up on a non-factory session. */
export interface LimitedEntryInfo {
  turnId: string;
  error: ErrorInfo;
  cause: LimitedCause;
  /** Automatic retries actually sent before giving up (0 when switched off at once). */
  retries: number;
}

/** Whether sends are held by a snooze right now (its time is still ahead, or it has none). */
export function isSnoozed(limited: SessionLimitedState | null | undefined, nowMs: number): boolean {
  if (limited?.choice !== "snooze") return false;
  return limited.snoozedUntil === null || Date.parse(limited.snoozedUntil) > nowMs;
}

/** The gate verdict for resuming a limited session now. */
export type ResumeCheck = { ok: true } | { ok: false; reason: string; resetsAt: string | null };

/** Re-checks a limited session's world before anything is sent to it again (#89). */
export interface ResumeGate {
  check(session: Session): ResumeCheck;
}

export interface ResumeGateDeps {
  projects: Pick<ProjectService, "get">;
  /** The session's provider as its runner loaded it (for the model catalog and its name). */
  providerInfo: (session: Session) => ProviderInfo | undefined;
  /**
   * Why the provider+model can't take work now (factory availability: detection issues,
   * usage-limit windows and back-offs).
   */
  providerUnavailable: (provider: string, model: string | null) => Unavailable | null;
  /**
   * The model health registry's bench (#80): why the provider+model is benched and until when,
   * or null when it is not benched now. A bench availability can't see (a dead endpoint) still
   * blocks a resume.
   */
  healthBenched?: (
    provider: string,
    model: string | null,
  ) => { reason: string; until: string } | null;
}

/**
 * The resume gate (#89): the data policy first (a model that newly may train in a blocking
 * project — #45, and #81's per-project allowance once it lands, both read through the shared
 * `modelAllowed`), then provider health. Health never overrides a policy block.
 */
export function createResumeGate(deps: ResumeGateDeps): ResumeGate {
  return {
    check(session) {
      const info = deps.providerInfo(session);
      let project: ReturnType<ProjectService["get"]> | null = null;
      if (session.projectId) {
        try {
          project = deps.projects.get(session.projectId);
        } catch {
          project = null;
        }
      }
      if (!modelAllowed(project, info, session.model)) {
        const name = modelDisplayName(info, session.model);
        return {
          ok: false,
          reason: `${name} may train on what it is sent, and ${project?.name ?? "this project"} blocks models that may train. Change the session's model, or allow may-train models for this project.`,
          resetsAt: null,
        };
      }
      const unavailable = deps.providerUnavailable(session.provider, session.model);
      if (unavailable) {
        return {
          ok: false,
          reason: unavailableText(info?.displayName ?? session.provider, unavailable),
          resetsAt: unavailable.until,
        };
      }
      const benched = deps.healthBenched?.(session.provider, session.model) ?? null;
      if (benched) {
        return {
          ok: false,
          reason: unavailableText(info?.displayName ?? session.provider, {
            reason: `benched (${benched.reason})`,
            until: benched.until,
          }),
          resetsAt: benched.until,
        };
      }
      return { ok: true };
    },
  };
}

export interface SessionLimitedDeps {
  store: Pick<EventStore, "append" | "subscribe">;
  repo: Pick<SessionRepo, "find" | "update" | "list">;
  gate: ResumeGate;
  /** Send CodeDen's continue message to a resumed session. */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  /** Deliver whatever queued while the session was limited (after it clears). */
  flush: (sessionId: string) => Promise<void>;
  /** Stop the session (the limited state's Stop choice). */
  stopSession: (sessionId: string) => Promise<unknown>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Re-check cadence when no reset is known (default `LIMITED_POLL_MS`). */
  pollMs?: number;
  log?: (message: string) => void;
}

/**
 * The visible Limited state for single-model agent sessions (#89): when automatic retry gives
 * up (exhausted, switched off, a usage limit with no known reset, a dead endpoint its switcher
 * won't recover), the session stays `idle` with `limited` set — reason and reset time when
 * known — instead of failing generically with a `run_failed` item. The user chooses: snooze
 * (sends held until the reset; the session-service gates `send`/`flushOutbox` on it), resume
 * at the reset, resume now, or stop. Every automatic or manual resume first re-checks the
 * data policy and provider health (`ResumeGate`): a blocked resume sends nothing, records why
 * in `blockedReason`, and stays Limited. State lives on the session row, so a restart
 * preserves it and re-arms its timer. Factory sessions are never Limited here: the factory
 * owns them (back-offs, a fresh start on the next model).
 */
export class SessionLimited {
  private readonly timers = new Map<string, unknown>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: SessionLimitedDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private pollMs(): number {
    return this.deps.pollMs ?? LIMITED_POLL_MS;
  }

  private marginMs(): number {
    return USAGE_LIMIT_MARGIN_MS;
  }

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
    // Limited sessions from before a restart: re-arm what their choice needs.
    setImmediate(() => {
      if (this.stopped) return;
      for (const session of this.deps.repo.list({ role: "agent", status: ["idle"] })) {
        if (session.limited) this.armFor(session);
      }
    });
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    const clearTimer = this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
    for (const timer of this.timers.values()) clearTimer(timer);
    this.timers.clear();
  }

  /** Sessions with a resume/snooze timer waiting (tests). */
  pending(): string[] {
    return [...this.timers.keys()];
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId) continue;
      if (e.type === "agent.turn.started") {
        this.clearTimerFor(e.sessionId);
      } else if (e.type === "session.updated") {
        const { session } = e.payload as { session: Session };
        if (session.archivedAt || session.status !== "idle" || !session.limited) {
          this.clearTimerFor(e.sessionId);
        }
      }
    }
  }

  /** Enter the limited state for a session `AutoRetry` gave up on. Idempotent across restarts. */
  enter(sessionId: string, entry: LimitedEntryInfo): void {
    try {
      const session = this.deps.repo.find(sessionId)?.session;
      if (!session || session.archivedAt || session.status !== "idle") return;
      if (session.limited) {
        this.armFor(session);
        return;
      }
      const resetsAt = entry.error.kind === "usage_limit" ? (entry.error.retryAt ?? null) : null;
      const limited: SessionLimitedState = {
        turnId: entry.turnId,
        error: entry.error,
        since: new Date(this.now()).toISOString(),
        resetsAt,
        choice: null,
        snoozedUntil: null,
      };
      const updated = this.deps.repo.update(sessionId, (s) => (s.limited ? s : { ...s, limited }));
      if (!updated.limited) return;
      this.notice(updated, limited.turnId, {
        level: "warning",
        message: `${this.causeText(entry)} The session is ${this.stateText(limited)} Nothing more is sent until you snooze it, resume it, or stop it.`,
        data: { limited: true, cause: entry.cause },
      });
    } catch (error) {
      this.deps.log?.(`limited for ${sessionId}: ${errorMessage(error)}`);
    }
  }

  /** The user's choice about a limited session (`POST /api/sessions/:id/limited`). */
  async choose(sessionId: string, action: LimitedAction): Promise<Session> {
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) throw conflict("No such session", "session_not_found");
    if (session.archivedAt) throw conflict("This session is archived", "archived");
    const limited = session.limited;
    if (!limited) throw conflict("This session is not limited", "not_limited");
    if (action === "stop") {
      this.clearTimerFor(sessionId);
      const cleared = this.deps.repo.update(sessionId, (s) =>
        s.limited ? { ...s, limited: null } : s,
      );
      this.notice(cleared, limited.turnId, {
        level: "info",
        message: "Stopped from the limited state.",
        data: { limited: false },
      });
      await this.deps.stopSession(sessionId);
      return this.deps.repo.find(sessionId)?.session ?? cleared;
    }
    if (action === "snooze") {
      const updated = this.deps.repo.update(sessionId, (s) =>
        s.limited
          ? {
              ...s,
              limited: {
                ...s.limited,
                choice: "snooze",
                snoozedUntil: s.limited.resetsAt,
                blockedReason: null,
              },
            }
          : s,
      );
      this.notice(updated, limited.turnId, {
        level: "info",
        message: limited.resetsAt
          ? `Snoozed until the limit resets (${limited.resetsAt}). Messages wait in the queue; nothing is sent meanwhile.`
          : "Snoozed (no reset time known): checked regularly, and it lifts when the data policy and provider health pass. Messages wait in the queue; nothing is sent meanwhile.",
        data: { limited: true, choice: "snooze" },
      });
      this.armFor(updated);
      return updated;
    }
    if (action === "resume_at_reset") {
      const updated = this.deps.repo.update(sessionId, (s) =>
        s.limited
          ? {
              ...s,
              limited: {
                ...s.limited,
                choice: "resume_at_reset",
                snoozedUntil: null,
                blockedReason: null,
              },
            }
          : s,
      );
      this.notice(updated, limited.turnId, {
        level: "info",
        message: limited.resetsAt
          ? `Will resume ${inAbout(Math.max(0, Date.parse(limited.resetsAt) + this.marginMs() - this.now()))}, re-checking the data policy and provider health first.`
          : "Will resume as soon as the data policy and provider health check pass (checked regularly; no reset time is known).",
        data: { limited: true, choice: "resume_at_reset" },
      });
      this.armFor(updated);
      const due = this.dueAt(updated);
      if (due !== null && due <= this.now()) await this.attemptResume(sessionId);
      return this.deps.repo.find(sessionId)?.session ?? updated;
    }
    // resume_now
    await this.attemptResume(sessionId);
    return this.deps.repo.find(sessionId)?.session ?? session;
  }

  /** A message from the user took the session over: the limited state ends (its notice says so). */
  userTookOver(sessionId: string): void {
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session?.limited) return;
    this.clearTimerFor(sessionId);
    const cleared = this.deps.repo.update(sessionId, (s) =>
      s.limited ? { ...s, limited: null } : s,
    );
    this.notice(cleared, session.limited.turnId, {
      level: "info",
      message: "A new message was sent, so the limited state ended.",
      data: { limited: false },
    });
  }

  private causeText(entry: LimitedEntryInfo): string {
    const what = entry.error.message;
    switch (entry.cause) {
      case "exhausted":
        return `Stopped after ${entry.retries} automatic ${entry.retries === 1 ? "retry" : "retries"} (${what}).`;
      case "disabled":
        return `Automatic retry is off, so this failure was not retried (${what}).`;
      case "no_reset":
        return `Usage limit reached and the provider gave no reset time (${what}).`;
      case "endpoint":
        return `The model endpoint is unavailable and nobody will switch it (${what}).`;
    }
  }

  private stateText(limited: SessionLimitedState): string {
    return limited.resetsAt
      ? `Limited until the reset at ${limited.resetsAt}.`
      : "Limited (no reset time known).";
  }

  /** The choice's absolute due time (a known reset), or null when its check is a poll. */
  private absoluteDue(session: Session): number | null {
    const limited = session.limited;
    if (!limited) return null;
    if (limited.choice === "snooze") {
      return limited.snoozedUntil ? Date.parse(limited.snoozedUntil) : null;
    }
    if (limited.choice === "resume_at_reset") {
      return limited.resetsAt ? Date.parse(limited.resetsAt) + this.marginMs() : null;
    }
    return null;
  }

  /** When the next automatic check is due, or null when the choice needs no timer. */
  private dueAt(session: Session): number | null {
    if (!session.limited) return null;
    const abs = this.absoluteDue(session);
    if (abs !== null) return abs;
    // No known reset: both choices probe on the poll cadence (a snooze lifts when the gate
    // passes, like resume-at-reset but without sending a continue).
    const choice = session.limited.choice;
    return choice === "snooze" || choice === "resume_at_reset" ? this.now() + this.pollMs() : null;
  }

  private armFor(session: Session): void {
    const due = this.dueAt(session);
    if (due === null) {
      this.clearTimerFor(session.id);
      return;
    }
    this.arm(session.id, due);
  }

  private arm(sessionId: string, at: number): void {
    this.clearTimerFor(sessionId);
    const setTimer = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const delay = Math.min(Math.max(0, at - this.now()), MAX_TIMER_MS);
    const timer = setTimer(() => void this.onDue(sessionId), delay);
    this.timers.set(sessionId, timer);
  }

  private clearTimerFor(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer === undefined) return;
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(timer);
    this.timers.delete(sessionId);
  }

  private async onDue(sessionId: string): Promise<void> {
    this.timers.delete(sessionId);
    if (this.stopped) return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session?.limited || session.archivedAt || session.status !== "idle") return;
    // A clamped timer (a reset further out than one setTimeout allows) fires early: re-arm
    // until the absolute due time instead of lifting or resuming ahead of it.
    const abs = this.absoluteDue(session);
    if (abs !== null && abs > this.now()) {
      this.arm(sessionId, abs);
      return;
    }
    try {
      if (session.limited.choice === "snooze") await this.liftSnooze(session);
      else if (session.limited.choice === "resume_at_reset") await this.attemptResume(sessionId);
    } catch (error) {
      this.deps.log?.(`limited resume for ${sessionId}: ${errorMessage(error)}`);
    }
  }

  /**
   * Resume now if the world still allows it: the gate re-checks the data policy and provider
   * health first. Blocked: nothing is sent, the reason is recorded, and the next check is
   * armed. Passed: the limited state clears and the session continues where it left off.
   */
  private async attemptResume(sessionId: string): Promise<void> {
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session?.limited || session.archivedAt || session.status !== "idle") return;
    const limited = session.limited;
    const check = this.deps.gate.check(session);
    if (!check.ok) {
      const updated = this.deps.repo.update(sessionId, (s) =>
        s.limited
          ? {
              ...s,
              limited: {
                ...s.limited,
                blockedReason: check.reason,
                resetsAt: check.resetsAt ?? s.limited.resetsAt,
              },
            }
          : s,
      );
      this.notice(updated, limited.turnId, {
        level: "warning",
        message: `Resume refused: ${check.reason}. Nothing was sent; the session stays Limited.`,
        data: { limited: true, blocked: true },
      });
      this.arm(
        sessionId,
        check.resetsAt ? Date.parse(check.resetsAt) + this.marginMs() : this.now() + this.pollMs(),
      );
      return;
    }
    // Clear first so the send gate lets CodeDen's own continue message through; restored on failure.
    this.clearTimerFor(sessionId);
    this.deps.repo.update(sessionId, (s) => (s.limited ? { ...s, limited: null } : s));
    try {
      const text = continueMessage(limited.error);
      await this.deps.send(sessionId, { text, attachments: [], from: "codeden" });
    } catch (error) {
      const restored = this.deps.repo.update(sessionId, (s) =>
        s.status === "idle" && !s.limited
          ? {
              ...s,
              limited: {
                ...limited,
                blockedReason: `Sending the resume failed: ${errorMessage(error)}`,
              },
            }
          : s,
      );
      this.notice(restored, limited.turnId, {
        level: "warning",
        message: `Resume failed to send (${errorMessage(error)}). The session stays Limited and will be checked again.`,
        data: { limited: true, blocked: true },
      });
      this.arm(sessionId, this.now() + this.pollMs());
      return;
    }
    const current = this.deps.repo.find(sessionId)?.session ?? session;
    this.notice(current, limited.turnId, {
      level: "info",
      message:
        "Resumed: the data policy and provider health check passed. The session continues where it left off.",
      data: { limited: false },
    });
    await this.deps.flush(sessionId).catch((error) => {
      this.deps.log?.(`limited flush for ${sessionId}: ${errorMessage(error)}`);
    });
  }

  /** A snooze reached its reset: lift it if the gate passes (queued messages then go), else re-snooze. */
  private async liftSnooze(session: Session): Promise<void> {
    const limited = session.limited;
    if (!limited) return;
    const check = this.deps.gate.check(session);
    if (!check.ok) {
      const until = check.resetsAt ?? new Date(this.now() + this.pollMs()).toISOString();
      const updated = this.deps.repo.update(session.id, (s) =>
        s.limited
          ? {
              ...s,
              limited: {
                ...s.limited,
                blockedReason: check.reason,
                snoozedUntil: until,
                resetsAt: check.resetsAt ?? s.limited.resetsAt,
              },
            }
          : s,
      );
      this.notice(updated, limited.turnId, {
        level: "warning",
        message: `Snooze ended, but resuming is still blocked: ${check.reason}. Snoozed again; nothing was sent.`,
        data: { limited: true, blocked: true },
      });
      this.arm(session.id, Date.parse(until));
      return;
    }
    this.clearTimerFor(session.id);
    const cleared = this.deps.repo.update(session.id, (s) =>
      s.limited ? { ...s, limited: null } : s,
    );
    this.notice(cleared, limited.turnId, {
      level: "info",
      message:
        "Snooze ended: the data policy and provider health check passed. Queued messages go now.",
      data: { limited: false },
    });
    await this.deps.flush(session.id).catch((error) => {
      this.deps.log?.(`limited flush for ${session.id}: ${errorMessage(error)}`);
    });
  }

  /** The limited notice in the failed turn, replaced as its state changes. */
  private notice(
    session: Session,
    turnId: string,
    body: {
      level: "info" | "warning";
      message: string;
      data: Record<string, string | number | boolean>;
    },
  ): void {
    if (!session.rootThreadId) return;
    this.deps.store.append([
      agentEventToNewEvent(session.id, {
        type: "item.completed",
        threadId: session.rootThreadId,
        turnId,
        item: {
          id: `limited-${turnId}`,
          kind: "notice",
          status: "completed",
          level: body.level,
          code: "limited",
          message: body.message,
          data: body.data,
        },
      }),
    ]);
  }
}
