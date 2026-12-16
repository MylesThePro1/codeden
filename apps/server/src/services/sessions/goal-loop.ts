import {
  type AgentEventOf,
  agentEventToNewEvent,
  CHECK_RUN_NOTICE,
  CheckRunData,
  failingCheckEvidence,
  GOAL_VERIFIER_SYSTEM,
  GOAL_VERIFY_NOTICE,
  type GoalEvidence,
  type GoalVerifyData,
  goalCardMessage,
  goalContinueMessage,
  goalVerifierPrompt,
  goalVerifyItemId,
  type Item,
  type Project,
  type ProviderInfo,
  parseGoalVerdict,
  type RawEventEnvelope,
  type Session,
  type SessionGoal,
  type Settings,
  type UserInput,
  verdictBlockedByEvidence,
} from "@codeden/contracts";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { rowToItemRecord } from "../../db/rows";
import { items } from "../../db/schema";
import { usageLedger } from "../../db/schema-usage";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import { mayTrainAllowedLogLine, mayTrainAllowedRecord } from "../providers/model-data-policy";
import type { UtilityService } from "../utility";
import { goalSkipReason, verifierGate } from "./goal";
import type { SessionRepo } from "./repo";

export interface GoalLoopDeps {
  db: Db;
  store: EventStore;
  repo: SessionRepo;
  /** The session's project (its data policy gates the verifier), when it has one. */
  project: (projectId: string) => Project | undefined;
  /** Providers as the utility rail sees them (the home runner's loaded providers). */
  providers: () => ProviderInfo[];
  settings: () => Settings;
  /** The utility-model rail (§7.4): judged through `complete`, gated at verify time. */
  utility: Pick<UtilityService, "complete">;
  /** Send CodeDen's message to an idle session, starting a turn. */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  /** A message waits for the session or is on its way to it: the loop must not also send. */
  hasPendingMessage: (sessionId: string) => boolean;
  /**
   * Why a factory session's goal must stop now (the project's daily factory budget), or
   * null. Checked with the goal's own caps before every verify round.
   */
  factoryOverBudget?: (session: Session) => Promise<string | null>;
  /**
   * Whether the checks loop is running this session's checks now: verify waits (bounded)
   * for that run to land, so the evidence is the fresh run, not the previous one, and the
   * two loops never send at once.
   */
  checksRunning?: (sessionId: string) => boolean;
  log?: (message: string) => void;
}

/**
 * Verified Goal mode (#85). After a root turn of an agent session completes (never a
 * compaction) while its goal is active, a verifier on the utility-model rail judges the
 * objective against evidence only — the turn's changed files, the latest project-check
 * results and the open todos; the agent's prose and plans are never shown to it.
 * Completion fails closed: a goal completes only when the verifier says `met`, no todo
 * is open, some evidence exists, and the latest check run in the evidence is green
 * (every check `passed`) — a failed or unfinished check can never be overridden by the
 * verifier (see `verdictBlockedByEvidence`). When the checks loop is running after the
 * turn, verify waits (bounded) for its fresh run instead of judging the previous one.
 * Not met: CodeDen
 * sends the verifier's next step as its own `codeden` message (`UserInput.goalRound`),
 * like the checks loop and automatic retry, for another round. Met: the goal completes
 * with a card in the turn. Hard caps stop the loop first — the goal's token budget
 * (agent-turn tokens from the usage ledger since the goal was set, goal turns ledgered
 * as `goal`), its round cap, and the factory daily budget in factory sessions — each
 * with a notice and no further sends. An open approval or question pauses the loop until
 * a person answers (then the next completed turn resumes it): a goal never answers its
 * own approvals. The verifier's model must pass the project's data-policy gate at verify
 * time; a blocked verifier fails the goal before any round is sent.
 */
export class GoalLoop {
  /** Sessions being verified now, so a second turn-end cannot verify twice. */
  private readonly verifying = new Set<string>();
  /** Verifier may-train runs already logged this process (#81 audit, once per run). */
  private readonly verifierMayTrainNoted = new Set<string>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: GoalLoopDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
    // A verify cut off by a restart: the goal goes back to active, and the next completed
    // turn verifies again. Nothing is sent on its own.
    for (const session of this.deps.repo.list({ role: "agent" })) {
      if (session.goal?.state === "verifying") {
        this.setGoal(session.id, (g) => ({ ...g, state: "active" }));
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
  }

  /** Whether the verifier is judging this session now. */
  isVerifying(sessionId: string): boolean {
    return this.verifying.has(sessionId);
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId || e.type !== "agent.turn.completed") continue;
      const sessionId = e.sessionId;
      const event = e.payload as AgentEventOf<"turn.completed">;
      setImmediate(() => void this.afterTurn(sessionId, event));
    }
  }

  private async afterTurn(sessionId: string, event: AgentEventOf<"turn.completed">): Promise<void> {
    if (this.stopped || this.verifying.has(sessionId)) return;
    try {
      const found = this.deps.repo.find(sessionId);
      const session = found?.session;
      const goal = session?.goal;
      if (!session || !goal || session.rootThreadId !== event.threadId) return;
      if (this.deps.repo.turn(sessionId, event.turnId)?.kind === "compact") return;
      if (goalSkipReason(session)) return;

      const open = this.openRequests(sessionId);
      if (goal.state === "paused") {
        if (goal.pausedReason === "user" || open.length > 0) return;
        // The approval or question a person just answered was the only pause: resume.
        this.setGoal(sessionId, (g) => {
          const { pausedReason: _reason, ...rest } = g;
          return { ...rest, state: "active" };
        });
      } else if (goal.state !== "active" && goal.state !== "verifying") {
        return;
      }
      await this.waitForChecks(sessionId);
      if (this.stopped) return;
      const evidence = this.evidence(sessionId, event.turnId, session);
      if (open.length > 0) {
        const waiting = open.some((i) => i.kind === "approval_request") ? "approval" : "question";
        const reason = `Goal paused: waiting for your ${waiting}.`;
        this.setGoal(sessionId, (g) => ({ ...g, state: "paused", pausedReason: waiting }));
        this.card(sessionId, event, {
          outcome: "paused",
          round: goal.round,
          maxRounds: goal.maxRounds,
          tokensSpent: this.tokensSpent(sessionId, goal.startedAt),
          tokenBudget: goal.tokenBudget,
          changedFiles: evidence.changedFiles,
          checks: evidence.checks,
          openTodos: evidence.openTodos,
          reason,
        });
        return;
      }

      // Hard caps first: a spent budget never reaches the verifier, let alone the agent.
      const tokens = this.tokensSpent(sessionId, goal.startedAt);
      if (tokens >= goal.tokenBudget) {
        return this.finish(
          sessionId,
          event,
          goal,
          "budget_spent",
          tokens,
          evidence,
          `Goal stopped: token budget spent (${tokens} of ${goal.tokenBudget} tokens)`,
        );
      }
      const factoryReason = await this.deps.factoryOverBudget?.(session);
      if (factoryReason) {
        return this.finish(
          sessionId,
          event,
          goal,
          "budget_spent",
          tokens,
          evidence,
          `Goal stopped: ${factoryReason}`,
        );
      }
      if (goal.round >= goal.maxRounds) {
        return this.finish(
          sessionId,
          event,
          goal,
          "budget_spent",
          tokens,
          evidence,
          `Goal stopped after ${goal.maxRounds} ${goal.maxRounds === 1 ? "round" : "rounds"} without verified evidence`,
        );
      }

      // The verifier's model passes the project's data policy at verify time (#45 gate).
      const project = session.projectId ? this.deps.project(session.projectId) : undefined;
      const gateInfo = verifierGate(this.deps.settings(), this.deps.providers(), project);
      if (!gateInfo.first) {
        const reason =
          `Goal verification refused: ${gateInfo.firstName} may train on what it is sent, and ` +
          `${project?.name ?? "this project"} blocks models that may train. Nothing was sent to it.`;
        return this.finish(sessionId, event, goal, "failed", tokens, evidence, reason);
      }
      this.noteVerifierMayTrain(session, project, gateInfo.first);

      this.verifying.add(sessionId);
      try {
        this.setGoal(sessionId, (g) => ({ ...g, state: "verifying", tokensSpent: tokens }));
        const raw = await this.deps.utility
          .complete("goal verifier", GOAL_VERIFIER_SYSTEM, goalVerifierPrompt(goal, evidence), {
            gate: gateInfo.gate,
          })
          .catch(() => null);
        // Paused, stopped or replaced while the verifier ran: leave the goal as it is.
        const fresh = this.deps.repo.find(sessionId)?.session;
        if (fresh?.goal?.state !== "verifying") return;
        const verdict = parseGoalVerdict(raw, new Date().toISOString());
        // Fail closed: no usable verdict (failure, timeout, prose) is never `met` — the
        // goal fails instead of completing or spending another verifier call guessing.
        if (!verdict) {
          return this.finish(
            sessionId,
            event,
            goal,
            "failed",
            tokens,
            evidence,
            "Goal verification failed: the verifier gave no usable verdict.",
          );
        }
        let judged = verdict;
        if (verdictBlockedByEvidence(verdict, evidence)) {
          const failing = failingCheckEvidence(evidence);
          const clauses: string[] = [];
          if (evidence.openTodos.length > 0) clauses.push("Open todos remain.");
          if (failing.length > 0)
            clauses.push(`Latest checks are not green (${failing.join(", ")}).`);
          if (clauses.length === 0) clauses.push("No changed files or check results show it met.");
          judged = {
            ...verdict,
            met: false,
            reason: `${verdict.reason} ${clauses.join(" ")}`,
            nextStep:
              verdict.nextStep ??
              (evidence.openTodos.length > 0
                ? "Finish the open todos."
                : failing.length > 0
                  ? "Fix the failing checks, then end your turn."
                  : "Make the change the objective asks for, then end your turn."),
          };
        }
        const judgedGoal: SessionGoal = { ...goal, tokensSpent: tokens, lastVerdict: judged };
        this.deps.store.append([
          {
            type: "goal.verified",
            sessionId,
            payload: { sessionId, goal: judgedGoal, verdict: judged },
          },
        ]);
        if (judged.met) {
          this.setGoal(sessionId, (g) => ({
            ...g,
            state: "complete",
            tokensSpent: tokens,
            lastVerdict: judged,
          }));
          const done = this.deps.repo.find(sessionId)?.session.goal ?? judgedGoal;
          this.card(sessionId, event, {
            outcome: "complete",
            round: goal.round,
            maxRounds: goal.maxRounds,
            tokensSpent: tokens,
            tokenBudget: goal.tokenBudget,
            changedFiles: evidence.changedFiles,
            checks: evidence.checks,
            openTodos: evidence.openTodos,
            verdict: judged,
          });
          this.deps.store.append([
            { type: "goal.completed", sessionId, payload: { sessionId, goal: done } },
          ]);
          return;
        }
        // Another message took over while the verifier ran: verify again after its turn.
        if (fresh.status !== "idle" || this.deps.hasPendingMessage(sessionId)) {
          this.setGoal(sessionId, (g) => ({
            ...g,
            state: "active",
            tokensSpent: tokens,
            lastVerdict: judged,
          }));
          return;
        }
        const round = goal.round + 1;
        this.setGoal(sessionId, (g) => ({
          ...g,
          state: "active",
          tokensSpent: tokens,
          lastVerdict: judged,
        }));
        this.card(sessionId, event, {
          outcome: "continuing",
          round,
          maxRounds: goal.maxRounds,
          tokensSpent: tokens,
          tokenBudget: goal.tokenBudget,
          changedFiles: evidence.changedFiles,
          checks: evidence.checks,
          openTodos: evidence.openTodos,
          verdict: judged,
        });
        try {
          await this.deps.send(sessionId, {
            text: goalContinueMessage(goal, judged, round, tokens),
            attachments: [],
            from: "codeden",
            goalRound: round,
          });
        } catch (error) {
          this.deps.log?.(`goal for ${sessionId}: send: ${errorMessage(error)}`);
        }
      } finally {
        this.verifying.delete(sessionId);
      }
    } catch (error) {
      this.deps.log?.(`goal for ${sessionId}: ${errorMessage(error)}`);
    }
  }

  /** End the goal at a cap or a failure: state, card and audit event; nothing is sent. */
  private finish(
    sessionId: string,
    event: AgentEventOf<"turn.completed">,
    goal: SessionGoal,
    state: "budget_spent" | "failed",
    tokens: number,
    evidence: GoalEvidence,
    reason: string,
  ): void {
    this.setGoal(sessionId, (g) => ({ ...g, state, tokensSpent: tokens }));
    const ended = this.deps.repo.find(sessionId)?.session.goal ?? { ...goal, state };
    this.card(sessionId, event, {
      outcome: state,
      round: goal.round,
      maxRounds: goal.maxRounds,
      tokensSpent: tokens,
      tokenBudget: goal.tokenBudget,
      changedFiles: evidence.changedFiles,
      checks: evidence.checks,
      openTodos: evidence.openTodos,
      reason,
    });
    this.deps.store.append([
      state === "budget_spent"
        ? {
            type: "goal.budget_spent" as const,
            sessionId,
            payload: { sessionId, goal: ended, reason },
          }
        : { type: "goal.failed" as const, sessionId, payload: { sessionId, goal: ended, reason } },
    ]);
  }

  /**
   * Wait (bounded) while the checks loop runs this session's checks after the turn, so
   * the evidence is that fresh run — and the checks loop's own send, if any, lands first.
   * A run that never registers here (no checks loop wired) waits nothing.
   */
  private async waitForChecks(sessionId: string): Promise<void> {
    for (let i = 0; i < 40 && !this.stopped && this.deps.checksRunning?.(sessionId); i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  /**
   * The #81 audit line for a verifier running on a may-train model under the project's
   * opt-in, once per session/provider/model in this process. Deliberately no
   * `startMeta.mayTrainAllowed` record: that slot tracks the session's own model run
   * (its dedup and clear-on-switch logic), and the verifier may run on another
   * provider/model entirely — the log line is its audit trail.
   */
  private noteVerifierMayTrain(
    session: Session,
    project: Project | undefined,
    first: { providerId: string; model: string | null },
  ): void {
    const providers = this.deps.providers();
    const record = mayTrainAllowedRecord(
      project,
      providers.find((p) => p.id === first.providerId),
      first.providerId,
      first.model,
    );
    if (!record) return;
    const key = `${session.id}:${record.provider}:${record.model ?? ""}`;
    if (this.verifierMayTrainNoted.has(key)) return;
    this.verifierMayTrainNoted.add(key);
    this.deps.log?.(mayTrainAllowedLogLine(record, session.id));
  }

  private setGoal(id: string, change: (g: SessionGoal) => SessionGoal): void {
    this.deps.repo.update(id, (s) => {
      if (!s.goal) return s;
      const goal = change(s.goal);
      return goal === s.goal ? s : { ...s, goal };
    });
  }

  /**
   * Agent-turn tokens in the usage ledger since the goal was set (reasoning is in
   * output). Deliberately every turn kind, not only `goal` turns: the budget bounds all
   * work done toward the objective since it was set (user turns included — conservative
   * by design); `kind` tags goal turns in the ledger for reporting.
   */
  private tokensSpent(sessionId: string, since: string): number {
    const row = this.deps.db
      .select({
        n: sql<number>`coalesce(sum(${usageLedger.inputTokens} + ${usageLedger.outputTokens} + ${usageLedger.cacheReadTokens} + ${usageLedger.cacheWriteTokens}), 0)`,
      })
      .from(usageLedger)
      .where(and(eq(usageLedger.sessionId, sessionId), gte(usageLedger.ts, since)))
      .get();
    return row?.n ?? 0;
  }

  /** Open approvals and questions of the session: an open one pauses the loop. */
  private openRequests(sessionId: string): Item[] {
    return this.deps.db
      .select()
      .from(items)
      .where(
        and(
          eq(items.sessionId, sessionId),
          inArray(items.kind, ["approval_request", "user_question"]),
          eq(items.status, "in_progress"),
        ),
      )
      .all()
      .map(rowToItemRecord)
      .map((r) => r.item);
  }

  /** The evidence the verifier judges: this turn's diff stat, latest checks, open todos. */
  private evidence(sessionId: string, turnId: string, session: Session): GoalEvidence {
    const turnItems = this.deps.db
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.turnId, turnId)))
      .all()
      .map(rowToItemRecord);
    const byPath = new Map<string, { path: string; additions?: number; deletions?: number }>();
    for (const r of turnItems) {
      const item = r.item;
      if (item.kind !== "tool_call" || item.toolKind !== "file_edit") continue;
      for (const c of item.changes) {
        const prev = byPath.get(c.path);
        byPath.set(c.path, {
          path: c.path,
          additions: (prev?.additions ?? 0) + (c.additions ?? 0),
          deletions: (prev?.deletions ?? 0) + (c.deletions ?? 0),
        });
      }
    }
    const changedFiles = [...byPath.values()].map((f) =>
      f.additions !== undefined || f.deletions !== undefined
        ? `${f.path} (+${f.additions ?? 0}/-${f.deletions ?? 0})`
        : f.path,
    );
    const checks = this.latestChecks(sessionId);
    const todos = this.deps.repo.rootItems(session, ["todo_list"]).at(-1);
    const openTodos =
      todos?.kind === "todo_list"
        ? todos.todos.filter((t) => t.status !== "completed").map((t) => t.text)
        : [];
    return { changedFiles, checks, openTodos };
  }

  /** The newest project-check run's results, as evidence lines; empty when none ran. */
  private latestChecks(sessionId: string): GoalEvidence["checks"] {
    const rows = this.deps.db
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.kind, "notice")))
      .orderBy(desc(items.position))
      .limit(10)
      .all()
      .map(rowToItemRecord);
    for (const r of rows) {
      const item = r.item;
      if (item.kind !== "notice" || item.code !== CHECK_RUN_NOTICE) continue;
      const parsed = CheckRunData.safeParse(item.data);
      if (!parsed.success) continue;
      return parsed.data.checks.map((c) => ({ command: c.command, status: c.status }));
    }
    return [];
  }

  /** Write the verify card into the turn it follows. */
  private card(
    sessionId: string,
    event: AgentEventOf<"turn.completed">,
    data: GoalVerifyData,
  ): void {
    if (this.stopped) return;
    try {
      this.deps.store.append([
        agentEventToNewEvent(sessionId, {
          type: "item.completed",
          threadId: event.threadId,
          turnId: event.turnId,
          item: {
            id: goalVerifyItemId(event.turnId),
            kind: "notice",
            status: "completed",
            level: data.outcome === "complete" ? "info" : "warning",
            code: GOAL_VERIFY_NOTICE,
            message: goalCardMessage(data),
            data,
          },
        }),
      ]);
    } catch (error) {
      this.deps.log?.(`goal for ${sessionId}: card: ${errorMessage(error)}`);
    }
  }
}
