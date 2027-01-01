import {
  type AgentEventOf,
  agentEventToNewEvent,
  CIRCLES_NOTICE,
  type Item,
  type ItemOf,
  type ProjectConfigFile,
  type RawEventEnvelope,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import {
  CHURN_EDITS,
  CIRCLE_FAILURES,
  type CircleThresholds,
  circlesMessage,
  extractPaths,
  MAX_CONSECUTIVE_NUDGES,
  normalizeEditedPath,
  redirectMessage,
  steerMessage,
  TurnTracker,
  type Verdict,
} from "./circles";
import type { SessionRepo } from "./repo";

/** A verdict as plain JSON, for the card's `data` (`NoticeItem.data` is `JsonValue`). */
function verdictJson(v: Verdict): Record<string, unknown> {
  if (v.kind === "circle") return { kind: "circle", command: v.command, failures: v.failures };
  if (v.kind === "churn") return { kind: "churn", path: v.path, edits: v.edits };
  return { kind: "drift", expected: v.expected, edited: v.edited };
}

export interface CirclesGuardDeps {
  store: EventStore;
  repo: SessionRepo;
  /** Send CodeDen's redirect message (queued behind a running turn like every message). */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  /**
   * Inject CodeDen's redirect into the running turn (`whenBusy: "steer"`); the send itself
   * queues the message when the turn ends before the steer lands.
   */
  steer: (sessionId: string, input: UserInput) => Promise<unknown>;
  /** Whether the session's provider reports the steer capability. */
  canSteer: (sessionId: string) => boolean;
  /** End the session's running turn without touching its queued messages. */
  interrupt: (sessionId: string) => Promise<unknown>;
  /** A message waits for the session or is on its way to it: the redirect then waits too. */
  hasPendingMessage: (sessionId: string) => boolean;
  /** Read-only projection of a linked GitHub issue's body, or null. */
  issueBody?: (projectId: string, number: number) => string | null;
  /** Read-only lookup of an automation run by id. */
  run?: (id: string) => { scope?: { paths?: string[] } } | undefined;
  /** The project's `.codeden/project.json`, read live for the session's project. */
  projectConfig?: (projectId: string) => ProjectConfigFile | null;
  log?: (message: string) => void;
}

/** One tracked turn: the detector for it, and whether the guard already stopped it. */
interface TurnState {
  threadId: string;
  turnId: string;
  tracker: TurnTracker;
  /** The guard interrupted this turn already (once per turn, circles only). */
  interrupted: boolean;
  /**
   * The mid-turn steer attempt for this turn, when one started; it answers whether the
   * redirect is on its way (steered, or queued by the send's fallback).
   */
  redirect?: Promise<boolean>;
}

/**
 * The circles guard: the harness's own watch for an agent going in circles (the "detecting
 * loops and drift" rail of docs/harness-roadmap.md; the no-progress stall supervisor is a
 * separate rail). While an agent session runs a root turn, every finished `command` and
 * `file_edit` call feeds a per-turn `TurnTracker`:
 *
 * - **Command circle** — the same command failed `CIRCLE_FAILURES` times in a row (its own
 *   runs; other commands may sit between them). The guard cards the turn, and on the verdict
 *   that crosses the threshold it **stops the turn** (interrupt, queued messages kept) —
 *   rerunning a failing command a fourth time is almost never the move.
 * - **Churn** — one file edited `CHURN_EDITS` times in the turn. The guard cards it; the turn
 *   keeps running (an edit spiral may still be converging), and the redirect comes at the
 *   turn's end.
 *
 * The circles verdict keeps its interrupt on every provider. The redirect itself is delivered
 * once: on a provider whose capabilities report `steer`, the guard steers it into the running
 * turn as soon as the first verdict fires (the interrupt follows for circles), and the turn's
 * end sends nothing more; a steer that fails, or a provider without the capability, falls back
 * to the end-of-turn send. At the turn's end (completed, or stopped by the guard) the
 * tracker's verdicts become the card's final message, and CodeDen sends its own redirect
 * message telling the agent what to do instead: name the cause, change one thing, or report
 * the blocker. At most `MAX_CONSECUTIVE_NUDGES` redirects go out in a row per session (steers
 * and sends together); a turn that fires nothing resets the count, and past the cap the guard
 * only cards the pattern for the PM or user to see. A failed turn gets no redirect (its
 * failure already tells the agent why). All state is in memory like the checks loop's runs: a
 * restart clears it.
 */
export class CirclesGuard {
  private readonly turns = new Map<string, TurnState>();
  /** Redirects sent in a row per session; a turn that fires nothing resets it. */
  private readonly nudges = new Map<string, number>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: CirclesGuardDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.turns.clear();
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId) continue;
      const sessionId = e.sessionId;
      if (e.type === "agent.turn.started") {
        this.onTurnStarted(sessionId, e.payload as AgentEventOf<"turn.started">);
      } else if (e.type === "agent.item.completed") {
        this.onItem(sessionId, e.payload as AgentEventOf<"item.completed">);
      } else if (
        e.type === "agent.turn.completed" ||
        e.type === "agent.turn.failed" ||
        e.type === "agent.turn.interrupted"
      ) {
        void this.onTurnEnded(sessionId, e.payload as AgentEventOf<"turn.completed">, e.type);
      }
    }
  }

  /** Track root turns of agent sessions only; everything else is another rail's business. */
  private tracked(sessionId: string): Session | undefined {
    const session = this.deps.repo.find(sessionId)?.session;
    if (session?.role !== "agent" || session.archivedAt) return undefined;
    return session;
  }

  private thresholdsFor(session: Session): CircleThresholds {
    const circles = session.projectId
      ? this.deps.projectConfig?.(session.projectId)?.circles
      : undefined;
    return {
      failures: circles?.failures ?? CIRCLE_FAILURES,
      churnEdits: circles?.churnEdits ?? CHURN_EDITS,
    };
  }

  private onTurnStarted(sessionId: string, event: AgentEventOf<"turn.started">): void {
    const session = this.tracked(sessionId);
    if (!session || session.rootThreadId !== event.threadId) return;
    const tracker = new TurnTracker(this.thresholdsFor(session));
    tracker.expected = this.expectedPaths(session);
    this.turns.set(sessionId, {
      threadId: event.threadId,
      turnId: event.turnId,
      tracker,
      interrupted: false,
    });
  }

  private onItem(sessionId: string, event: AgentEventOf<"item.completed">): void {
    const state = this.turns.get(sessionId);
    if (!state || state.turnId !== event.turnId || event.item.kind !== "tool_call") return;
    const item = event.item as ItemOf<"tool_call">;
    if (item.toolKind === "command") {
      // A command that never reported how it ended (some providers) says nothing about a loop.
      if (item.exitCode === null || item.exitCode === undefined) return;
      if (item.exitCode === 0) {
        state.tracker.passed(item.command);
        return;
      }
      if (!state.tracker.circle(item.command)) return;
      this.card(sessionId, state, "item.updated");
      // Stop the turn once: a fourth identical failure is almost never the move. Churn keeps
      // running — an edit spiral may still be converging — and is redirected when it fires
      // (a steer) or at the turn's end. The redirect itself goes out first, so a steerable
      // provider has it in the turn the agent was running.
      if (!state.interrupted) {
        state.interrupted = true;
        state.redirect ??= this.steerRedirect(sessionId, state);
        void this.deps.interrupt(sessionId).catch((error) => {
          this.deps.log?.(`circles for ${sessionId}: interrupt: ${errorMessage(error)}`);
        });
      }
    } else if (item.toolKind === "file_edit") {
      const session = this.tracked(sessionId);
      const roots = [session?.worktreePath, session?.cwd];
      let carded = false;
      for (const change of item.changes) {
        const normalized = normalizeEditedPath(change.path, roots);
        if (state.tracker.edited(normalized)) carded = true;
      }
      if (carded) {
        this.card(sessionId, state, "item.updated");
        state.redirect ??= this.steerRedirect(sessionId, state);
      }
    }
  }

  /**
   * Deliver the turn's redirect mid-turn as a steer, on a provider that reports the steer
   * capability. Answers whether the message is on its way — steered into the running turn,
   * or queued by the send's own fallback when the turn ends before the steer lands — so the
   * end-of-turn send can be skipped. Anything else (no steer capability, a pending message,
   * the nudge cap, a failed steer) answers false: the end-of-turn send delivers as before.
   */
  private async steerRedirect(sessionId: string, state: TurnState): Promise<boolean> {
    const session = this.tracked(sessionId);
    if (!session || session.worktreeRemovedAt) return false;
    if (!this.deps.canSteer(sessionId)) return false;
    if (this.deps.hasPendingMessage(sessionId)) return false;
    const sent = this.nudges.get(sessionId) ?? 0;
    if (sent >= MAX_CONSECUTIVE_NUDGES) return false;
    try {
      await this.deps.steer(sessionId, {
        text: steerMessage(state.tracker.verdicts()),
        attachments: [],
        from: "codeden",
      });
    } catch (error) {
      this.deps.log?.(`circles for ${sessionId}: steer: ${errorMessage(error)}`);
      return false;
    }
    this.nudges.set(sessionId, sent + 1);
    return true;
  }

  /** Card the turn with the tracker's verdicts; the message grows as more fire. */
  private card(
    sessionId: string,
    state: TurnState,
    type: "item.updated" | "item.completed",
    verdicts: Verdict[] = state.tracker.verdicts(),
  ): void {
    if (this.stopped) return;
    const message = circlesMessage(verdicts);
    if (!message) return;
    const item: Item = {
      id: `circles-${state.turnId}`,
      kind: "notice",
      status: "completed",
      level: "warning",
      code: CIRCLES_NOTICE,
      message,
      data: { verdicts: verdicts.map(verdictJson) } as any,
    };
    try {
      // While the turn runs the card lands as an update, the way a check run's card first
      // lands; the turn's end completes it with the final message.
      this.deps.store.append([
        agentEventToNewEvent(sessionId, {
          type,
          threadId: state.threadId,
          turnId: state.turnId,
          item,
        }),
      ]);
    } catch (error) {
      this.deps.log?.(`circles for ${sessionId}: card: ${errorMessage(error)}`);
    }
  }

  private expectedPaths(session: Session): string[] {
    const found = new Set<string>();
    let issueNumber: number | null = null;
    if (session.issue?.number != null) issueNumber = session.issue.number;
    else {
      const m = /^issue:(\d+)$/.exec(session.workKey);
      if (m) issueNumber = Number(m[1]);
    }
    if (issueNumber !== null && session.projectId && this.deps.issueBody) {
      const body = this.deps.issueBody(session.projectId, issueNumber);
      if (body) for (const p of extractPaths(body)) found.add(p);
    }
    for (const p of extractPaths(session.workKey)) found.add(p);
    for (const p of session.scope?.paths ?? []) found.add(p);
    if (session.automationRunId && this.deps.run) {
      const run = this.deps.run(session.automationRunId);
      for (const p of run?.scope?.paths ?? []) found.add(p);
    }
    return [...found];
  }

  private async onTurnEnded(
    sessionId: string,
    event: AgentEventOf<"turn.completed">,
    type: "agent.turn.completed" | "agent.turn.failed" | "agent.turn.interrupted",
  ): Promise<void> {
    const state = this.turns.get(sessionId);
    if (!state || state.turnId !== event.turnId) return;
    this.turns.delete(sessionId);
    state.tracker.drift();
    const verdicts = state.tracker.verdicts();
    if (verdicts.length > 0) this.card(sessionId, state, "item.completed", verdicts);
    else this.nudges.set(sessionId, 0);
    // A failed turn already tells the agent why (auto-retry or the error card); its next turn
    // starts from this turn's card. Completed and stopped turns get the redirect.
    if (verdicts.length === 0 || type === "agent.turn.failed") return;
    // A steerable provider already has the redirect — steered mid-turn, or queued by the
    // send's fallback when the turn ended before the steer landed. Await it either way: the
    // attempt may still be in flight when the turn's own end arrives.
    if (state.redirect && (await state.redirect)) return;
    const session = this.tracked(sessionId);
    if (!session || session.worktreeRemovedAt) return;
    if (this.deps.hasPendingMessage(sessionId)) return;
    const sent = this.nudges.get(sessionId) ?? 0;
    if (sent >= MAX_CONSECUTIVE_NUDGES) return;
    this.nudges.set(sessionId, sent + 1);
    try {
      await this.deps.send(sessionId, {
        text: redirectMessage(verdicts),
        attachments: [],
        from: "codeden",
      });
    } catch (error) {
      this.deps.log?.(`circles for ${sessionId}: send: ${errorMessage(error)}`);
      this.nudges.set(sessionId, sent);
    }
  }
}
