import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { isDeepStrictEqual } from "node:util";
import type {
  AutonomyLevel,
  CompactSessionResponse,
  ForkSessionRequest,
  ForkSessionResponse,
  HandoffSessionRequest,
  HandoffSessionResponse,
  JsonValue,
  ProviderInfo,
  QueuedMessage,
  QueuedMessageHold,
  QueueSender,
  RespondRequest,
  ReviewSessionRequest,
  ReviewSessionResponse,
  RewindPreviewResponse,
  RewindSessionRequest,
  RewindSessionResponse,
  RoleDefaults,
  SendMessageRequest,
  SendMessageResponse,
  Session,
  SessionDetail,
  StartSessionRequest,
  StartSessionResponse,
  UpdateSessionRequest,
  UserInput,
  WorkspaceRequest,
} from "@codeden/contracts";
import {
  adaptiveSessionSendBudgetMs,
  freeProvider,
  hasFreeModel,
  isActiveSession,
  isFactorySession,
  newSessionGoal,
  nextFreeModel,
  OPENCODE_PROVIDER_ID,
  type Project,
  projectBlocksTraining,
  StartLatencyWindow,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { SandboxService } from "../../execution/sandboxes";
import type { McpTokenStore } from "../../mcp/tokens";
import type { SettingsStore } from "../../settings-store";
import { expandProjectSkill } from "../agent-config/project-skills";
import { expandWorkflowSkill } from "../agent-config/workflow-skills";
import type { ArtifactService } from "../artifacts";
import { badRequest, conflict, errorMessage, RunnerLoginRequired, ServiceError } from "../errors";
import type { InboxService } from "../inbox-service";
import type { MemoryService } from "../memory/memory-service";
import type { PathClaims } from "../path-claims";
import { projectDefaultProvider } from "../projects/project-config";
import type { ProjectService } from "../projects/project-service";
import type { ProjectRedetector } from "../projects/redetector";
import { assertFreeModel, resolveModel } from "../providers/model-choice";
import {
  assertModelAllowed,
  mayTrainAllowedLogLine,
  mayTrainAllowedRecord,
  modelAllowed,
  modelDisplayName,
  modelTrainingOf,
  sameMayTrainAllowed,
} from "../providers/model-data-policy";
import { supportedSpeed } from "../providers/model-speed";
import {
  isRemoteRunner,
  type RunnerDeps,
  type RunnerPort,
  runnerErrorCode,
  runnerForSession,
  toServiceError,
} from "../runner-port";
import type { UtilityService } from "../utility";
import { agentSlotReason } from "./agent-slots";
import { assertProjectActive, inArchivedProject } from "./archived-project";
import { archivedRoleRefusal, isArchivedRoleSession } from "./archived-role";
import { freezeAppTest, freezeChecks, roundAfter, withRound } from "./checks";
import { compactingRefusal, compactionRunning, compactRefusal, startCompaction } from "./compact";
import { derivePurpose, deriveWorkKey, findConflicts } from "./conflicts";
import { planFork } from "./fork";
import { TERMINAL_GOAL_STATES } from "./goal";
import { planHandoff } from "./handoff";
import { type InputDecorator, mayHaveStarted } from "./input-decorator";
import type { LaunchFork, SessionLauncher } from "./launcher";
import { isSnoozed } from "./limited";
import type { Outbox } from "./outbox";
import {
  isSigninError,
  isTransientRunnerError,
  isTurnRunningError,
  isWorkspaceMissingError,
  OutboxHolds,
} from "./outbox-holds";
import {
  allowedLevel,
  planModeUnsupported,
  readOnlyUnsupported,
  unrestrictedRefused,
} from "./permissions";
import { AUTO_ORDER, autoOrder } from "./provider-order";
import type { Answerer, QuestionBroker } from "./questions";
import { applyPendingConfig, updateSession } from "./reconfigure";
import type { PendingStart, SessionRepo, StoredStartMeta } from "./repo";
import { planReview } from "./review";
import { performRewind, rewindPreview, rewindRefusal } from "./rewind";
import { sweepStalledStarts as sweepStarts } from "./start-progress";
import { startWorkspace } from "./start-workspace";
import { runsAnew, SessionStops, StoppedMeanwhile } from "./stops";
import { isTurnLimitError, type SharedTurnLimit, turnLimitError } from "./turn-limit";

export interface SessionServiceDeps extends RunnerDeps {
  /** The user's home folder, when the bundled workflow skills are on; absent or null: off. */
  workflowSkillsHome?: () => string | null;
  repo: SessionRepo;
  /** The event log: a rewind's divider notice is written into the turn it landed on. */
  store: EventStore;
  projects: ProjectService;
  inbox: InboxService;
  artifacts: ArtifactService;
  settings: SettingsStore;
  launcher: SessionLauncher;
  outbox: Outbox;
  questions: QuestionBroker;
  /** Revokes a stopped session's MCP tokens. */
  tokens: Pick<McpTokenStore, "revokeSession">;
  /** Writes the summary in a handoff's brief (§7.4); without it the brief quotes the last reply. */
  utility?: Pick<UtilityService, "handoffSummary">;
  /**
   * The pre-compaction memory flush (#84): distils staged entries before a compaction runs.
   * Additive only — a flush that is off, empty or failing never changes compaction.
   */
  memory?: Pick<MemoryService, "flushBeforeCompaction">;
  /** Wait before retrying a queued message the runner could not take (default 30 s). */
  outboxRetryMs?: number;
  /** Failed deliveries before a queue hold stops retrying by itself (default 6). */
  outboxMaxAttempts?: number;
  /**
   * The user's own message ended a session's limited state (#89): `SessionLimited` clears the
   * state and says so in the transcript. Without it the service just clears the field.
   */
  onLimitedTakeover?: (sessionId: string) => void;
  /** Refuses starts a project's sandboxes can't host (`docs/remote-runners.md` §8). */
  sandboxes?: Pick<SandboxService, "assertStartable" | "wants"> &
    Partial<Pick<SandboxService, "assertPlacement" | "power" | "recordFor" | "identityFor">>;
  /**
   * Brings a project's record up to date with its folder (`isGitRepo`) when the start-up check
   * hasn't reached it yet (#425). Without it, starts trust the record as it is.
   */
  projectChecks?: Pick<ProjectRedetector, "current">;
  /** The shared turn limit across all projects (#3); without it every turn starts at once. */
  turnLimit?: SharedTurnLimit;
  /** Live path claims shared with the factory; without it session path overlap is off. */
  pathClaims?: PathClaims;
  /** Server log sink for the may-train opt-in audit line (#81); stderr when unset. */
  log?: (message: string) => void;
  /** The providers the last setup check found installed and signed in; null before the first. */
  ready?: () => ReadonlySet<string> | null;
}

/** The default server log sink: stderr, like the utility jobs' warnings. */
function defaultServerLog(message: string): void {
  console.warn(`[codeden] ${new Date().toISOString()} ${message}`);
}

/** What the session service needs from the checks loop (`ChecksLoop`). */
export interface CheckRuns {
  /** End the session's check run; true when one was running. */
  cancel(sessionId: string, outcome: "stopped" | "superseded"): Promise<boolean>;
  /** Whether checks are running for the session now. */
  isRunning(sessionId: string): boolean;
}

/** What the session service needs from the background registry (`BackgroundCommands`, #86). */
export interface BackgroundRuns {
  /** Kill the session's background trees for a Stop; true when any were running. */
  stopForInterrupt(sessionId: string): Promise<boolean>;
}

interface StopOptions {
  sure?: boolean;
  force?: boolean;
  timeoutMs?: number;
}

const BUSY = new Set(["running", "waiting"]);
const NOT_STARTED = new Set(["created", "queued", "starting"]);
/** Statuses in which the next queued message is delivered. */
const FLUSHABLE = new Set(["idle", "interrupted", "failed"]);
/** Final outcomes a stop never rewrites: the session's status keeps saying what happened. */
const FINISHED = new Set(["completed", "failed", "stopped"]);
/**
 * How long the next queued message may wait on a session that says a turn runs before the
 * queue checks with the runner that the turn is real (a lost turn end would otherwise leave
 * it waiting forever).
 */
const QUEUE_STALL_MS = 2 * 60_000;

/**
 * The first wait of a new start that found no free model anywhere: the queue retries it after
 * this, then the launcher's bounded backoff takes over.
 */
const FREE_MODEL_WAIT_MS = 15_000;

/**
 * Agent sessions: start (with the §8.4 conflict check), messages, steering, interrupts,
 * approvals and stop. Starts return immediately; the runner work happens in the background
 * and shows up through the event stream.
 */
export class SessionService {
  /** Background launches, so tests and shutdown can await them. */
  readonly launching = new Map<string, Promise<void>>();
  /** Rewrites a turn's input at send time (the orchestration status digest, §8.4). */
  private inputDecorator: InputDecorator | undefined;
  private checkRuns: CheckRuns | undefined;
  private backgrounds: BackgroundRuns | undefined;
  private readonly holds: OutboxHolds;
  /** Recent send steps (the provider call), for sizing the next send's deadline (#280). */
  private readonly sendLatency = new StartLatencyWindow(32);
  /** Recent waits before a send was dequeued (the checkpoint chain), for its wait allowance. */
  private readonly sendWaitLatency = new StartLatencyWindow(32);
  /**
   * Sessions with a turn on its way to the runner (between the status check and the runner's
   * answer). Another message for one of them waits in the queue instead of racing it into a
   * second turn.
   */
  private readonly delivering = new Set<string>();
  /**
   * Sessions being stopped with their queue kept (`stopKeepingQueue`). A message for one of them
   * waits in the queue, which moves on with the rest, instead of starting a turn on it.
   */
  private readonly retiring = new Set<string>();
  /** One queue reconciliation at a time (the watchdog, recovery and the turn limit may all ask). */
  private reconciling = false;
  /** Sessions whose missing worktree is being recreated: one attempt, never two at once. */
  private readonly recovering = new Set<string>();
  private readonly stops = new SessionStops();

  constructor(private readonly deps: SessionServiceDeps) {
    this.holds = new OutboxHolds({
      retryMs: deps.outboxRetryMs,
      maxAttempts: deps.outboxMaxAttempts,
      onRetry: (id) => void this.flushOutbox(id).catch(() => undefined),
    });
  }

  setInputDecorator(fn: InputDecorator): void {
    this.inputDecorator = fn;
  }

  /** The checks loop (§9 Project checks): Stop and new messages end a check run. */
  setCheckRuns(runs: CheckRuns): void {
    this.checkRuns = runs;
  }

  /** Background commands (#86): Stop between turns ends a session's background trees. */
  setBackgrounds(runs: BackgroundRuns): void {
    this.backgrounds = runs;
  }

  /**
   * Model and effort (applied on the next turn), autonomy and plan mode (pushed to the runner)
   * or title.
   */
  async update(id: string, req: UpdateSessionRequest): Promise<Session> {
    if (req.goal !== undefined || req.goalState !== undefined) {
      const session = this.deps.repo.get(id);
      if (session.role !== "agent") {
        throw badRequest("A verified goal can only be set on an agent session", "goal_not_agent");
      }
      if (req.goalState !== undefined && req.goal === undefined && !session.goal) {
        throw badRequest("This session has no goal to change", "no_goal");
      }
      // Resuming an ended goal is refused: it would resurrect spent rounds and budget.
      // Setting a new goal (req.goal) starts over deliberately instead.
      if (
        req.goalState === "active" &&
        req.goal === undefined &&
        session.goal &&
        TERMINAL_GOAL_STATES.includes(session.goal.state)
      ) {
        throw badRequest(
          `This goal has ended (${session.goal.state}); set a new goal instead of resuming it`,
          "goal_terminal",
        );
      }
    }
    if (req.untilChecksPass !== undefined || req.checkRounds !== undefined) {
      const session = this.deps.repo.get(id);
      if (session.role !== "agent" || !session.checks?.commands.length) {
        throw badRequest(
          "This session has no project checks: add `checks` to .codeden/project.json and start a new session",
          "no_checks",
        );
      }
    }
    if (
      req.autonomy === "read_only" ||
      req.autonomy === "unrestricted" ||
      req.planMode !== undefined
    ) {
      const session = this.deps.repo.get(id);
      if (req.autonomy === "read_only") {
        this.assertReadOnlySupported(session.role, session.provider, req.autonomy, id);
      }
      const refused = req.autonomy === "unrestricted" && unrestrictedRefused(session);
      if (refused) throw badRequest(refused, "unrestricted_refused");
      if (req.planMode !== undefined) {
        this.assertPlanModeSupported(session.role, session.provider, id);
      }
    }
    if (req.model !== undefined || req.speed !== undefined) {
      const session = this.deps.repo.get(id);
      const model = req.model === undefined ? session.model : req.model;
      if (req.speed) assertSpeed(this.provider(session.provider, id), model, req.speed);
      // Changing models never carries a paid tier over implicitly.
      else if (model !== session.model && session.speed) req = { ...req, speed: null };
      // Switching to a model that may train is refused in a blocking project (#10).
      if (req.model !== undefined) {
        assertModelAllowed(this.projectOf(session), this.provider(session.provider, id), req.model);
        // The owner's free-models-only directive: a session never switches onto a paid model
        // (or one whose free status is unknown); the picker only offers free ones anyway.
        try {
          assertFreeModel(
            this.runnerOf(id).providers(),
            { provider: session.provider, model: req.model ?? null },
            "Session model",
            this.deps.settings.get().providers.approvedPaidModels,
          );
        } catch (error) {
          throw badRequest(errorMessage(error), "model_not_free");
        }
      }
    }
    const updated = await updateSession(this.deps.repo, this.runnerOf(id), id, req);
    if (req.goal !== undefined && updated.goal) {
      this.deps.repo.appendGoalEvent({
        type: "goal.set",
        sessionId: id,
        payload: { sessionId: id, goal: updated.goal },
      });
    }
    if (req.goalState === "stopped" || req.goalState === "paused") {
      // A goal round already queued must not run one more turn after the stop/pause.
      for (const queued of this.deps.outbox.list(id)) {
        if (queued.input.goalRound !== undefined) this.deps.outbox.remove(queued, "dropped");
      }
    }
    if (req.model !== undefined) {
      // The label the new model was chosen under (#10), and queued messages may go again.
      this.deps.repo.setStartMeta(id, (m) => ({
        ...(m ?? fallbackMeta()),
        modelTraining: modelTrainingOf(this.provider(updated.provider, id), req.model),
      }));
      // Switching onto a may-train model under the project's #81 opt-in leaves its audit
      // record (and a log line); switching away from one clears the stale record.
      this.noteMayTrainAllowed(updated, { clearStale: true });
      this.holds.release(id);
    }
    return updated;
  }

  /** Refuse a fork, handoff or review whose model may train in a blocking project (#10). */
  private assertPlannedAllowed(session: Session, sourceId: string): void {
    assertModelAllowed(
      this.projectOf(session),
      this.provider(session.provider, sourceId),
      session.model,
    );
  }

  /**
   * The #81 audit record for `session`'s current model in its project, or null when the model
   * does not may-train or the project has not opted in to open/free models.
   */
  private mayTrainRecord(session: Session) {
    return mayTrainAllowedRecord(
      this.projectOf(session),
      this.provider(session.provider, session.id),
      session.provider,
      session.model,
    );
  }

  /**
   * Record (once per project/provider/model run) and log a session running on a may-train
   * model under its project's #81 opt-in. `forceLog` is for a just-created session whose meta
   * already carries the record; `clearStale` (a model switch) drops a record for a model the
   * session no longer runs. Identifiers only, never prompt or config data.
   */
  private noteMayTrainAllowed(
    session: Session,
    opts: { forceLog?: boolean; clearStale?: boolean } = {},
  ): void {
    const record = this.mayTrainRecord(session);
    const existing = this.deps.repo.find(session.id)?.startMeta?.mayTrainAllowed;
    const same = sameMayTrainAllowed(existing, record);
    if (same && !opts.forceLog) return;
    if (!record && (!existing || !opts.clearStale)) return;
    if (!(same && record)) {
      this.deps.repo.setStartMeta(session.id, (m) => ({
        ...(m ?? fallbackMeta()),
        mayTrainAllowed: record ?? undefined,
      }));
    }
    if (record && (opts.forceLog || !same)) {
      (this.deps.log ?? defaultServerLog)(mayTrainAllowedLogLine(record, session.id));
    }
  }

  /** A session's project, or null when it has none (or it is gone). */
  private projectOf(session: Session): Project | null {
    if (!session.projectId) return null;
    try {
      return this.deps.projects.get(session.projectId);
    } catch {
      return null;
    }
  }

  /**
   * Reject the `read_only` level on a provider that cannot enforce it (§11.2), as loaded by the
   * session's runner (the home runner for a session not made yet).
   */
  private assertReadOnlySupported(
    role: Session["role"],
    providerId: string,
    level: AutonomyLevel,
    sessionId?: string,
  ) {
    const problem = readOnlyUnsupported(role, level, this.provider(providerId, sessionId));
    if (problem) throw badRequest(problem, "read_only_unsupported");
  }

  /** Reject plan mode for role sessions and on providers without `capabilities.planMode`. */
  private assertPlanModeSupported(role: Session["role"], providerId: string, sessionId?: string) {
    const problem = planModeUnsupported(role, this.provider(providerId, sessionId));
    if (problem) throw badRequest(problem, "plan_mode_unsupported");
  }

  detail(id: string): SessionDetail {
    const found = this.deps.repo.find(id);
    if (!found) this.missing(id);
    return {
      session: found.session,
      usage: found.usage,
      followups: this.deps.repo.latestFollowups(found.session),
      startMeta: this.deps.repo.publicStartMeta(found.startMeta),
      queuedMessages: this.deps.outbox.count(id),
    };
  }

  async start(req: StartSessionRequest): Promise<StartSessionResponse> {
    const { repo, projects } = this.deps;
    // The workspace follows `isGitRepo`: read it once the folder has been checked since start.
    if (req.projectId) await this.deps.projectChecks?.current(req.projectId);
    const project = req.projectId ? projects.get(req.projectId) : null;
    if (project?.archivedAt) throw badRequest("The project is archived", "project_archived");
    if (!project && req.role !== "orchestrator") {
      throw badRequest("projectId is required for this role", "project_required");
    }
    if (req.goal !== undefined && req.role !== "agent") {
      throw badRequest("A verified goal can only be set on an agent session", "goal_not_agent");
    }
    // Refused before the conflict check: a worktree that can't be made is never queued either.
    const workspace = startWorkspace(req.workspace, project);
    const purpose = derivePurpose(req.purpose, req.input?.text);
    const workKey = deriveWorkKey({
      workKey: req.workKey,
      issueNumber: req.issue?.number,
      purpose,
    });
    const scope = { projectId: req.projectId, ...req.scope };
    const pathSession =
      !!this.deps.pathClaims &&
      req.role === "agent" &&
      !isFactorySession({ startedBy: req.startedBy });
    const candidatePaths =
      pathSession && req.projectId
        ? (this.deps.pathClaims?.pathsForStart({
            projectId: req.projectId,
            paths: req.scope?.paths,
            issue: req.issue,
          }) ?? [])
        : [];
    const overlaps =
      req.projectId && candidatePaths.length > 0
        ? (this.deps.pathClaims?.overlaps(
            req.projectId,
            candidatePaths.map((entry) => entry.path),
          ) ?? [])
        : [];

    // Scope path overlap is handled by the live path-claim policy above; workKey and area
    // conflicts keep the §8.4 conflict resolution flow.
    const conflictScope = pathSession ? { ...scope, paths: undefined } : scope;
    const conflicts = findConflicts(
      { workKey, scope: conflictScope },
      repo.activeWork(req.projectId),
    );
    let queuedBehind: string[] = [];
    let forced: StoredStartMeta["forced"] = null;
    if (conflicts.length > 0) {
      const decision = req.conflict;
      if (!decision) return { status: "conflict", existing: conflicts };
      switch (decision.resolution) {
        case "skip":
          return { status: "skipped" };
        case "join": {
          const target = repo.get(decision.sessionId);
          if (target.projectId !== req.projectId) {
            throw badRequest("Can only join a session in the same project", "join_mismatch");
          }
          if (req.input) {
            // An agent-started (delegate) start has no sender of its own in the queue's enum.
            await this.send(
              target.id,
              { input: req.input, whenBusy: "queue" },
              req.startedBy.kind === "agent" ? "codeden" : req.startedBy.kind,
            );
          }
          return { status: "joined", sessionId: target.id };
        }
        case "wait":
          queuedBehind = decision.behindId ? [decision.behindId] : conflicts.map((c) => c.id);
          break;
        case "force":
          forced = { reason: decision.reason, conflictsWith: conflicts.map((c) => c.id) };
          break;
      }
    }
    if (project?.queueOnOverlap && overlaps.length > 0) {
      queuedBehind = [...new Set([...queuedBehind, ...overlaps.map((holder) => holder.sessionId)])];
    }

    // A new agent session beyond the machine-wide limit waits in the queue like one behind
    // conflicting work; the queue starts it, oldest first, when a slot frees (#603).
    const cap = this.agentSlot(req.role);
    const waiting = queuedBehind.length > 0 || cap !== null;
    const built = this.buildSession(req, project, {
      purpose,
      workKey,
      scope,
      queued: waiting,
    });
    const session = built.session;
    // A start with no free model anywhere waits in the same queue, with its own reason.
    const queued = waiting || built.freeWait !== null;
    const mayTrain = this.mayTrainRecord(session);
    const meta: StoredStartMeta = {
      workspaceMode: workspace.mode,
      workspaceFallback: null,
      forced,
      queuedBehind,
      // The label the chosen model carried now (#10): a later send is refused if it turns may-train.
      modelTraining: modelTrainingOf(this.provider(session.provider), session.model),
      // The #81 audit record when this model may train under the project's opt-in.
      ...(mayTrain ? { mayTrainAllowed: mayTrain } : {}),
      // A pending start keeps its pasted images and files as artifacts, like a queued message.
      pending: queued
        ? { input: req.input && this.externalize(session, req.input), workspace }
        : null,
      // What a role session is compared with when its role's provider setting changes.
      ...(req.role !== "agent" && {
        roleProvider: this.deps.settings.get().providers[req.role].provider,
      }),
      // A delegate child's reporting record (#88), written with the session itself so a fast
      // first turn cannot outrun it.
      ...(req.delegate
        ? {
            delegate: {
              ...req.delegate,
              state: "running" as const,
              corrections: 0,
              stalledLevel: 0,
              approvalNotified: [] as string[],
              lastActivityAt: new Date().toISOString(),
            },
          }
        : {}),
    };
    repo.create(session, meta);
    if (!queued) this.deps.pathClaims?.syncSession(session);
    if (cap !== null && queuedBehind.length === 0) this.waitForSlot(session.id, cap);
    else if (built.freeWait && queuedBehind.length === 0)
      this.waitForFreeModel(session.id, built.freeWait);
    if (session.goal) {
      this.deps.repo.appendGoalEvent({
        type: "goal.set",
        sessionId: session.id,
        payload: { sessionId: session.id, goal: session.goal },
      });
    }
    if (mayTrain) this.noteMayTrainAllowed(session, { forceLog: true });
    const overlap = overlaps.length > 0 ? { sessionId: session.id, holders: overlaps } : undefined;
    if (queued) {
      return {
        status: "queued",
        sessionId: session.id,
        behind: queuedBehind,
        ...(overlap ? { overlap } : {}),
      };
    }
    this.launchInBackground(session.id, req.input, workspace);
    return { status: "started", sessionId: session.id, ...(overlap ? { overlap } : {}) };
  }

  /** Whether a queued session still overlaps live path claims outside `excluded`. */
  pathOverlapBlocked(session: Session, excluded: ReadonlySet<string>): boolean {
    const claims = this.deps.pathClaims;
    if (!claims || !session.projectId || session.role !== "agent" || isFactorySession(session))
      return false;
    if (!this.deps.projects.get(session.projectId).queueOnOverlap) return false;
    const paths = claims.pathsForSession(session).map((entry) => entry.path);
    return claims.overlaps(session.projectId, paths, excluded).length > 0;
  }

  /**
   * The machine-wide agent limit when no slot is free for a new session of `role` (#603), null
   * when one is or the role is exempt (the orchestrator and project managers never count).
   */
  private agentSlot(role: Session["role"]): number | null {
    if (role !== "agent") return null;
    const limit = this.deps.settings.get().limits.maxActiveSessions;
    return this.deps.repo.activeAgents() >= limit ? limit : null;
  }

  /** Say that a queued session waits for a free slot of the machine-wide agent limit. */
  private waitForSlot(id: string, limit: number): void {
    this.deps.repo.workspaceUpdate([id], (s) => ({
      ...s,
      workspace: {
        ...s.workspace,
        waiting: {
          reason: agentSlotReason(limit),
          retryAt: new Date(Date.now() + 30_000).toISOString(),
        },
      },
    }));
  }

  /** Say that a queued session waits for a free model, and when the queue retries it. */
  private waitForFreeModel(id: string, wait: { reason: string; retryAt: string }): void {
    this.deps.repo.workspaceUpdate([id], (s) => ({
      ...s,
      workspace: { ...s.workspace, waiting: wait },
    }));
  }

  /**
   * Fork an agent session (§9): a new session with a copy of its conversation, in a new
   * worktree started from its latest checkpoint, or from a named turn's ("Fork from here",
   * `fork.ts`). The worktree is made in the background.
   */
  async fork(id: string, req: ForkSessionRequest): Promise<ForkSessionResponse> {
    const { repo, projects } = this.deps;
    await this.sourceProjectChecked(id);
    const plan = await planFork({ repo, projects, runner: this.runnerOf(id) }, id, req);
    this.assertPlannedAllowed(plan.session, id);
    plan.meta.modelTraining = modelTrainingOf(
      this.provider(plan.session.provider, id),
      plan.session.model,
    );
    const mayTrain = this.mayTrainRecord(plan.session);
    if (mayTrain) plan.meta.mayTrainAllowed = mayTrain;
    repo.create(plan.session, plan.meta);
    if (mayTrain) this.noteMayTrainAllowed(plan.session, { forceLog: true });
    this.launchInBackground(plan.session.id, undefined, plan.start.workspace, plan.start.fork);
    return { sessionId: plan.session.id };
  }

  /**
   * Hand an agent session off (§9): a new session, on any provider, with its code as a fork has
   * it and a brief of its work as the first message, which starts a turn (`handoff.ts`). The
   * worktree is made in the background. The brief is kept with the start metadata, and the
   * launcher sends it with whichever start opens the session, so a failed first start keeps it.
   */
  async handoff(id: string, req: HandoffSessionRequest): Promise<HandoffSessionResponse> {
    const { repo, projects, utility } = this.deps;
    await this.sourceProjectChecked(id);
    const plan = await planHandoff({ repo, projects, runner: this.runnerOf(id), utility }, id, req);
    this.assertPlannedAllowed(plan.session, id);
    plan.meta.modelTraining = modelTrainingOf(
      this.provider(plan.session.provider, id),
      plan.session.model,
    );
    const mayTrain = this.mayTrainRecord(plan.session);
    if (mayTrain) plan.meta.mayTrainAllowed = mayTrain;
    repo.create(plan.session, plan.meta);
    if (mayTrain) this.noteMayTrainAllowed(plan.session, { forceLog: true });
    this.launchInBackground(plan.session.id, undefined, plan.start.workspace, plan.start.fork);
    return { sessionId: plan.session.id };
  }

  /**
   * Review an agent session's changes (§9): a new read-only session, on any provider that
   * enforces read-only, with its code as a handoff has it and a review brief as the first
   * message, which starts a turn (`review.ts`). The worktree is made in the background, and the
   * launcher delivers the brief as it does a handoff's.
   */
  async review(id: string, req: ReviewSessionRequest): Promise<ReviewSessionResponse> {
    const { repo, projects } = this.deps;
    await this.sourceProjectChecked(id);
    const plan = await planReview({ repo, projects, runner: this.runnerOf(id) }, id, req);
    this.assertPlannedAllowed(plan.session, id);
    plan.meta.modelTraining = modelTrainingOf(
      this.provider(plan.session.provider, id),
      plan.session.model,
    );
    const mayTrain = this.mayTrainRecord(plan.session);
    if (mayTrain) plan.meta.mayTrainAllowed = mayTrain;
    repo.create(plan.session, plan.meta);
    if (mayTrain) this.noteMayTrainAllowed(plan.session, { forceLog: true });
    this.launchInBackground(plan.session.id, undefined, plan.start.workspace, plan.start.fork);
    return { sessionId: plan.session.id };
  }

  /** Fork, handoff and review refuse a project that isn't a git repository: check it first. */
  private async sourceProjectChecked(sessionId: string): Promise<void> {
    const projectId = this.deps.repo.find(sessionId)?.session.projectId;
    if (projectId) await this.deps.projectChecks?.current(projectId);
  }

  /**
   * A start that made no progress for 10 minutes on a real step (workspace, setup, opening)
   * explains itself, fails, and gets a Retry item (#5); Retry continues the same session,
   * never a second one. A live start waiting for a free start slot is left alone (#633).
   */
  sweepStalledStarts(): void {
    sweepStarts({
      repo: this.deps.repo,
      inbox: this.deps.inbox,
      live: (id) => this.deps.launcher.isStarting?.(id) === true,
      cancel: (id) => void this.deps.launcher.cancel?.(id, "superseded"),
    });
  }

  /** Start a queued session whose blockers finished (called by the queue). */
  startQueued(session: Session): void {
    const meta = this.deps.repo.find(session.id)?.startMeta;
    // A fork, handoff or review queued before its first start has no pending input of its own:
    // its plan (workspace and fork) waits in `forkStart` (a handoff's brief in `handoffBrief`).
    const pending: PendingStart = meta?.pending ?? {
      workspace: meta?.forkStart?.workspace ?? { mode: "worktree" },
      ...(meta?.forkStart?.fork ? { fork: meta.forkStart.fork } : {}),
    };
    this.deps.repo.setStartMeta(session.id, (m) => ({
      ...(m ?? meta ?? fallbackMeta()),
      pending: null,
    }));
    const started = this.deps.repo.update(session.id, (s) =>
      s.status === "queued"
        ? {
            ...s,
            status: "starting",
            workspace: s.workspace?.waiting ? { ...s.workspace, waiting: undefined } : s.workspace,
          }
        : s,
    );
    this.deps.pathClaims?.syncSession(started);
    this.launchInBackground(
      session.id,
      pending.input,
      pending.workspace,
      pending.fork,
      pending.attempts,
    );
  }

  /** Send now, steer or queue (`whenBusy`); `from` labels the message if it is queued. */
  async send(
    id: string,
    req: SendMessageRequest,
    from: QueueSender = "user",
  ): Promise<SendMessageResponse> {
    // A session that is being stopped takes it once that is over, with a new agent. Told to stop
    // again meanwhile, it takes nothing: the last word was to stop.
    const isStopped = this.stops.watch(id);
    if (req.whenBusy !== "reject" && !this.retiring.has(id)) {
      await this.stops.over(id);
      if (isStopped()) throw new StoppedMeanwhile();
    }
    let session = this.deps.repo.get(id);
    assertProjectActive(this.deps.projects, session);
    // A newer session holds the role: this one stays archived (§8.1).
    if (isArchivedRoleSession(session)) throw archivedRoleRefusal(session);
    if (NOT_STARTED.has(session.status) || session.workspace?.waiting?.login)
      return this.enqueue(id, req.input, from);
    if (session.limited) {
      // Limited (#89): a snoozed session, and any sender but the user, waits in the queue —
      // nothing is sent into the limited world. The user's own message ends the state.
      if (isSnoozed(session.limited, Date.now()) || from !== "user")
        return this.enqueue(id, req.input, from);
      this.endLimited(id);
      session = this.deps.repo.get(id);
    }
    // A turn on its way to the runner counts as running, though there is nothing to steer yet.
    // So does a session being retired: the message moves on with its queue (`stopKeepingQueue`).
    const delivering = this.delivering.has(id) || this.retiring.has(id);
    // A busy status only counts while a turn or an open request is really behind it: a lost
    // turn end or an answered request must not leave the owner unable to send. An old queued
    // message is the proof it is stale; a fresh one waits (a turn may be starting).
    const busy = BUSY.has(session.status);
    const live = busy && this.hasLiveTurn(session);
    if (busy && !live) {
      const next = this.deps.outbox.peek(id);
      if (next && Date.now() - Date.parse(next.createdAt) >= QUEUE_STALL_MS) {
        if (this.settleStaleTurn(id)) await this.flushOutbox(id);
        return this.enqueue(id, req.input, from);
      }
    }
    if (busy || delivering) {
      if (req.whenBusy === "reject") throw conflict("A turn is running", "turn_running");
      // An upload is taken once: store it before steering, so a fallback to the queue reuses
      // the stored form instead of an upload id that is gone.
      const input = this.storable(session, req.input);
      if (req.whenBusy === "steer" && !delivering) {
        try {
          await this.steer(id, input);
          return { status: "steered" };
        } catch (error) {
          const code = runnerErrorCode(error);
          // The provider has no turn to steer after all (it just ended, or the provider ended it
          // because it lost the conversation): settle the status and let the queue go next.
          if (code === "no_turn") {
            this.deps.repo.update(id, (s) => (BUSY.has(s.status) ? { ...s, status: "idle" } : s));
            const queued = this.enqueue(id, input, from);
            this.flushIfSettled(id);
            return queued;
          }
          // A compaction can't be steered: the message goes once it ends.
          if (code !== "compacting") throw error;
        }
      }
      return this.enqueue(id, input, from);
    }
    // Its place in the queue, should it end up there: ahead of messages that arrive meanwhile.
    const place = this.deps.outbox.reserve();
    // Same as above: a message that may fall back to the queue keeps its stored form.
    const input = this.storable(session, req.input);
    try {
      await this.sendNow(session, input, from, isStopped);
    } catch (error) {
      // No shared turn slot yet: the message waits in the queue, in its place, and goes when
      // one frees (the session already says why and where).
      if (isTurnLimitError(error)) {
        if (req.whenBusy === "reject") throw error;
        return this.enqueue(id, input, from, place);
      }
      if (error instanceof RunnerLoginRequired && from === "user") {
        const queued = this.enqueue(id, input, from, place);
        this.waitForLogin(id, error);
        return queued;
      }
      // The provider is still running a turn the server had not seen: the message waits for it.
      if (isTurnRunningError(error)) {
        if (req.whenBusy === "reject") throw conflict("A turn is running", "turn_running");
        // Say the turn is running, so its end is what delivers the queue (not an immediate retry).
        this.deps.repo.update(id, (s) => (s.status === "idle" ? { ...s, status: "running" } : s));
        return this.enqueue(id, input, from, place);
      }
      // No free model right now: the message waits in its place and the hold retries it with
      // backoff as the catalog is re-read. The session is not failed for it.
      if (error instanceof ServiceError && error.code === "no_free_model") {
        const queued = this.enqueue(id, input, from, place);
        this.holds.hold(id, true, errorMessage(error));
        return queued;
      }
      // CodeDen's own roles never lose a message to a runner restart: it waits in the queue.
      // The user sees the error instead; a wake (`reject`) is retried by its scheduler.
      // A planned restart keeps the user's message too: it goes once the new runner is ready.
      const restarting = runnerErrorCode(error) === "draining";
      if (
        (from === "user" && !restarting) ||
        req.whenBusy === "reject" ||
        !isTransientRunnerError(error)
      ) {
        throw error;
      }
      this.holds.hold(id, true, `The message could not be sent: ${errorMessage(error)}`);
      return this.enqueue(id, input, from, place);
    }
    this.holds.release(id);
    return { status: "sent" };
  }

  /** Whether a session's provider supports steering a running turn (`capabilities.steer`). */
  canSteer(id: string): boolean {
    const session = this.deps.repo.find(id)?.session;
    return Boolean(session && this.provider(session.provider, id)?.capabilities.steer);
  }

  async steer(id: string, raw: UserInput): Promise<void> {
    const session = this.deps.repo.get(id);
    assertProjectActive(this.deps.projects, session);
    if (!BUSY.has(session.status)) throw conflict("No turn is running", "no_turn");
    if (!this.provider(session.provider, id)?.capabilities.steer) {
      throw conflict("This provider cannot steer a running turn", "unsupported");
    }
    if (compactionRunning(this.deps.repo, session)) throw compactingRefusal();
    const input = this.forRunner(session, raw);
    await this.runnerOf(id)
      .request({ name: "session.steer", sessionId: id, input })
      .catch((e) => {
        throw toServiceError(e);
      });
  }

  async interrupt(id: string): Promise<void> {
    this.deps.outbox.clear(id);
    // Nothing left to retry: a hold from an earlier failure must not block the next message.
    this.holds.release(id);
    await this.endTurn(id);
  }

  /**
   * Interrupt the running turn but keep its queued messages: they go next, in order ("send
   * now" on a turn that cannot be steered).
   */
  async interruptKeepingQueue(id: string): Promise<void> {
    await this.endTurn(id);
  }

  private async endTurn(id: string): Promise<void> {
    const session = this.deps.repo.get(id);
    // Stop ends the check run AND the background trees (#86 review): neither is skipped for
    // the other. Between turns that is the whole request — a check run only ever happens
    // between turns, so cancelling one also settles it. Backgrounds stopped during a turn
    // fall through to the provider interrupt below, which still runs beside them.
    let handled = false;
    if (await this.checkRuns?.cancel(id, "stopped")) handled = true;
    if (
      (await this.backgrounds?.stopForInterrupt(id)) &&
      !handled &&
      session.status !== "running" &&
      session.status !== "waiting"
    ) {
      handled = true;
    }
    if (handled) return;
    try {
      await this.runnerOf(id).request({ name: "session.interrupt", sessionId: id });
    } catch (error) {
      const code = runnerErrorCode(error);
      // Nothing to interrupt: the turn the status names is gone. Settle it so the queue goes.
      if (code === "unknown_session" || code === "no_turn") {
        this.settleStaleTurn(id, true);
        return;
      }
      throw toServiceError(error);
    }
  }

  /**
   * "Compact now" (`./compact`): the provider compacts the conversation as a turn of its own.
   * Refused while a turn runs, checks run or messages wait, on providers without
   * `capabilities.compact`, and for sessions with no conversation yet or archived. Messages sent
   * meanwhile queue behind it.
   */
  async compact(id: string): Promise<CompactSessionResponse> {
    const session = this.deps.repo.get(id);
    assertProjectActive(this.deps.projects, session);
    const refusal = compactRefusal(session, this.provider(session.provider, id), {
      delivering: this.delivering.has(id),
      queued: this.deps.outbox.count(id),
      checking: this.checkRuns?.isRunning(id) ?? false,
    });
    if (refusal) throw refusal;
    // Watched from here on: a stop during the memory flush must also call the compaction off.
    const isStopped = this.stops.watch(id);
    // The memory flush runs first (#84): it distils staged entries from the transcript as it
    // stands, and never throws into the compaction (its own failures are noticed separately).
    await this.deps.memory?.flushBeforeCompaction(session).catch(() => undefined);
    // A model picked but not yet applied runs this compaction (it runs on the loaded
    // provider session, not through the next message's pending-config step).
    await applyPendingConfig(this.deps.repo, this.runnerOf(id), session);
    const turnLimit = this.deps.turnLimit;
    if (turnLimit && !turnLimit.admit(session)) throw turnLimitError(turnLimit.reason(id));
    this.delivering.add(id);
    try {
      await this.stops.over(id);
      if (isStopped()) throw new StoppedMeanwhile();
      const { repo, launcher } = this.deps;
      const runnerOf = (s: string) => this.runnerOf(s);
      await startCompaction({ repo, launcher, runnerOf, isStopped }, repo.get(id));
    } finally {
      this.delivering.delete(id);
      this.deps.turnLimit?.release(id);
      // Messages that arrived meanwhile go once the compaction is over (or didn't start).
      if (this.deps.outbox.count(id) > 0) this.flushIfSettled(id);
    }
    return { status: "compacting" };
  }

  /**
   * In-place rewind (`./rewind`): this session continues from the end of an earlier turn —
   * code, conversation, or both — with a guided summary compaction after it when
   * `summarizeFocus` was asked for. Refused while a turn runs, checks run or messages wait,
   * and on providers that can't rewind a conversation (disabled with that reason, never
   * simulated). Messages sent meanwhile queue and go to the rewound conversation.
   */
  async rewind(id: string, req: RewindSessionRequest): Promise<RewindSessionResponse> {
    const session = this.deps.repo.get(id);
    assertProjectActive(this.deps.projects, session);
    if (this.deps.repo.moving(id)) {
      throw conflict("Workspace transition in progress. Retry when it finishes.", "workspace_busy");
    }
    const provider = this.provider(session.provider, id);
    const refusal = rewindRefusal(session, provider, req, {
      delivering: this.delivering.has(id),
      queued: this.deps.outbox.count(id),
      checking: this.checkRuns?.isRunning(id) ?? false,
    });
    if (refusal) throw refusal;
    // The same shared-checkout rail as a send (`sendNow`): restoring files under another
    // active task's checkout would rewrite/delete the tree it is working in.
    if (
      req.scope !== "conversation" &&
      (session.worktreePath || session.workspace?.owner) &&
      session.cwd &&
      this.deps.repo
        .inFolder(session.cwd)
        .some(
          (other) => other.id !== id && (isActiveSession(other) || this.delivering.has(other.id)),
        )
    ) {
      throw conflict(
        "Another task is using this checkout. Wait for it to finish or fork it.",
        "workspace_busy",
      );
    }
    this.delivering.add(id);
    try {
      return await performRewind(
        {
          repo: this.deps.repo,
          store: this.deps.store,
          projects: this.deps.projects,
          launcher: this.deps.launcher,
          runnerOf: (s) => this.runnerOf(s),
          provider,
          isStopped: this.stops.watch(id),
        },
        session,
        req,
      );
    } finally {
      this.delivering.delete(id);
      if (this.deps.outbox.count(id) > 0) this.flushIfSettled(id);
    }
  }

  /** What a code rewind to `turnId` would lose (the dialog's confirmation list, `./rewind`). */
  async rewindPreview(id: string, turnId: string): Promise<RewindPreviewResponse> {
    const session = this.deps.repo.get(id);
    return rewindPreview(
      {
        repo: this.deps.repo,
        store: this.deps.store,
        projects: this.deps.projects,
        launcher: this.deps.launcher,
        runnerOf: (s) => this.runnerOf(s),
        provider: this.provider(session.provider, id),
        isStopped: this.stops.watch(id),
      },
      session,
      turnId,
    );
  }

  /** Answer a question or approval; `by` is who answered a question (the user or the PM). */
  async respond(id: string, req: RespondRequest, by: Answerer = "user"): Promise<void> {
    this.deps.repo.get(id);
    // Questions asked through CodeDen's ask_user tool are answered here, not by the provider.
    if (await this.deps.questions.respond(id, req.requestId, req.response, by)) return;
    await this.runnerOf(id)
      .request({
        name: "session.respond",
        sessionId: id,
        requestId: req.requestId,
        response: req.response,
      })
      .catch((e) => {
        throw toServiceError(e);
      });
    const resolution: JsonValue =
      req.response.kind === "approval"
        ? {
            decision: req.response.decision,
            decidedBy: req.response.decidedBy ?? "user",
            ...(req.response.actor ? { actor: req.response.actor } : {}),
          }
        : req.response.kind === "answer"
          ? {
              answers: req.response.answers,
              decidedBy: by,
              ...(req.response.actor ? { actor: req.response.actor } : {}),
            }
          : { status: "cancelled" };
    this.deps.inbox.closeForRequest(id, req.requestId, resolution);
  }

  /**
   * Stop a session: drop its queued messages, end its provider process, revoke its MCP tokens
   * and expire its open approvals and questions (cancelled, never approved, #29). A session
   * that already finished (completed, failed) keeps its status. `sure`: only when the runner says
   * that its agent is gone, so a runner that can't be asked is a failure too. `force`: ends the
   * agent's process without waiting for it.
   */
  stop(id: string, opts: StopOptions = {}): Promise<Session> {
    return this.stops.run(id, () => this.end(id, opts));
  }

  private async end(id: string, opts: StopOptions): Promise<Session> {
    const session = this.deps.repo.get(id);
    this.deps.outbox.clear(id);
    this.holds.release(id);
    // A start still waiting for a slot or preparing must not open later: end it now.
    this.deps.launcher.cancel?.(id, "stopped");
    if (session.status !== "queued" && session.status !== "created") {
      try {
        await this.runnerOf(id).request(
          { name: "session.stop", sessionId: id, ...(opts.force ? { force: true } : {}) },
          opts.timeoutMs ?? 15_000,
        );
      } catch (error) {
        const code = runnerErrorCode(error);
        const isAway = code === "runner_unavailable" && !opts.sure;
        if (code !== "unknown_session" && !isAway) throw toServiceError(error);
      }
    }
    // The provider process is gone, so its tokens go too (§8.3), whatever status the session
    // keeps: a failed session isn't revoked by the lifecycle. Resuming mints a new token.
    this.deps.tokens.revokeSession(id);
    // The requests themselves end cancelled, not just their inbox items (#29), so no
    // live-looking approval card survives in the transcript either.
    this.deps.repo.cancelOpenRequests(id, true);
    this.deps.inbox.dismissRequestsForSession(id, "session stopped");
    return this.deps.repo.update(id, (s) => {
      // A stopped session's goal stops with it (#85): nothing verifies or continues it.
      const goal =
        s.goal &&
        (s.goal.state === "active" || s.goal.state === "paused" || s.goal.state === "verifying")
          ? (() => {
              const { pausedReason: _reason, ...rest } = s.goal;
              return { ...rest, state: "stopped" as const };
            })()
          : s.goal;
      const withGoal = goal !== s.goal ? { ...s, goal } : s;
      // A limited session's state ends with the stop (#89), whichever door stops it.
      const withLimited = withGoal.limited ? { ...withGoal, limited: null } : withGoal;
      return FINISHED.has(s.status)
        ? withLimited
        : { ...withLimited, status: "stopped", endedAt: new Date().toISOString(), limited: null };
    });
  }

  /**
   * Stop a session whose queued messages move on to another session (a role moved to another
   * provider, `RoleSessions`): they are returned instead of dropped. They leave the queue
   * before anything is awaited, so no delivery can send one to the session being stopped, and a
   * message that arrives meanwhile is queued (`retiring`) and returned with them; if the stop
   * fails they go back in their places.
   */
  async stopKeepingQueue(id: string): Promise<QueuedMessage[]> {
    const taken = this.deps.outbox.clear(id);
    this.retiring.add(id);
    try {
      await this.stop(id);
    } catch (error) {
      this.retiring.delete(id);
      this.restoreQueued(taken);
      this.flushIfSettled(id);
      throw error;
    }
    this.retiring.delete(id);
    // Whatever was queued while the runner stopped it.
    return [...taken, ...this.deps.outbox.clear(id)];
  }

  /** Put messages taken with `stopKeepingQueue` back in their session's queue, in their places. */
  restoreQueued(messages: QueuedMessage[]): void {
    for (const message of messages) this.deps.outbox.restore(message);
  }

  /**
   * Queue messages taken from another session (`stopKeepingQueue`) for this one, in their
   * order and each with its sender. They are delivered like any queued message.
   */
  adoptQueued(id: string, messages: Pick<QueuedMessage, "input" | "from">[]): void {
    for (const message of messages) this.deps.outbox.push(id, message.input, message.from);
    if (messages.length > 0) this.flushIfSettled(id);
  }

  /**
   * Send the next queued message once no turn is running (idle, or after a failed or
   * interrupted turn). If delivery fails the message goes back in its place and delivery
   * pauses (`OutboxHolds`); only an error that is not a runner restart fails the session. A
   * turn still running on the runner is no error: the message waits for its end. A workspace
   * that is gone is recreated once, then the message stops with a reason instead of retrying
   * forever.
   */
  async flushOutbox(id: string): Promise<void> {
    await this.flushAttempt(id, false);
  }

  /** `recovered`: a missing workspace was already recreated once in this attempt. */
  private async flushAttempt(id: string, recovered: boolean): Promise<void> {
    if (this.holds.isHeld(id) || this.delivering.has(id) || this.retiring.has(id)) return;
    const next = this.deps.outbox.peek(id);
    if (!next) return;
    let session = this.deps.repo.get(id);
    // Limited (#89): queued messages wait until a resume (or the user's message) clears it.
    if (session.limited) return;
    if (session.workspace?.waiting?.login) return;
    // A busy status with no turn behind it and an old message waiting: settle it, so the
    // queue goes instead of waiting for a turn end that will never come. A fresh entry is
    // left alone (its turn may have started and not been recorded yet).
    if (
      BUSY.has(session.status) &&
      !this.hasLiveTurn(session) &&
      Date.now() - Date.parse(next.createdAt) >= QUEUE_STALL_MS
    ) {
      if (!this.settleStaleTurn(id)) return;
      session = this.deps.repo.get(id);
    }
    if (!FLUSHABLE.has(session.status) || isArchivedRoleSession(session)) return;
    // Its project was archived while the message waited: it stays queued, undelivered.
    if (inArchivedProject(this.deps.projects, session)) return;
    // The workspace the message needs is gone (a removal behind the session's record, a
    // path deleted outside CodeDen): mark it and recreate it once. A failure stops the
    // message with a reason instead of retrying it forever.
    if (
      !recovered &&
      !this.recovering.has(id) &&
      !this.deps.repo.moving(id) &&
      !session.workspace?.releasing &&
      (session.worktreeRemovedAt || this.workspaceMissing(session))
    ) {
      const recovery = await this.recoverWorkspace(session);
      if (!recovery.ok) {
        this.holds.fail(id, recovery.reason);
        return;
      }
      session = this.deps.repo.get(id);
    }
    this.deps.outbox.remove(next, "sent");
    try {
      await this.sendNow(session, next.input, next.from);
      // Delivered: a hold from an earlier failure has nothing left to retry.
      this.holds.release(id);
    } catch (error) {
      if (isTurnLimitError(error)) {
        // Held behind the line: the wait is on the session, and the slot's release retries it.
        this.deps.outbox.restore(next);
        return;
      }
      // Stopped on the way: a stop drops what is queued, and this was a moment ago.
      if (error instanceof ServiceError && error.code === "stopped") return;
      if (isTurnRunningError(error)) {
        this.deps.outbox.restore(next);
        // A turn the server did not know about runs on the runner: say so, so its end (not an
        // immediate retry) delivers the queue.
        this.deps.repo.update(id, (s) => (s.status === "idle" ? { ...s, status: "running" } : s));
        return;
      }
      if (error instanceof RunnerLoginRequired) {
        this.deps.outbox.restore(next);
        this.waitForLogin(id, error);
        return;
      }
      // The workspace is gone, or restoring it failed: one recovery, then a visible stop.
      const waits =
        (error instanceof ServiceError &&
          ["workspace_busy", "model_may_train", "no_free_model"].includes(error.code)) ||
        isSigninError(error);
      const workspaceGone =
        isWorkspaceMissingError(error) ||
        (!waits &&
          !isTransientRunnerError(error) &&
          Boolean(this.deps.repo.find(id)?.session.worktreeRemovedAt));
      if (workspaceGone) {
        this.deps.outbox.restore(next);
        if (!recovered && !this.recovering.has(id)) {
          const recovery = await this.recoverWorkspace(this.deps.repo.get(id));
          if (recovery.ok) {
            await this.flushAttempt(id, true);
            return;
          }
          this.holds.fail(id, recovery.reason);
          return;
        }
        this.holds.fail(id, `The queued message could not be sent: ${errorMessage(error)}`);
        return;
      }
      const reason = `The queued message could not be sent: ${errorMessage(error)}`;
      this.holds.hold(id, isTransientRunnerError(error), reason);
      this.deps.outbox.restore(next);
      // The model newly may train (#10): the message waits in its place, undelivered, until the
      // model changes or the project allows it. The session itself has not failed.
      if (error instanceof ServiceError && error.code === "model_may_train") return;
      // No free model right now: the hold above retries with backoff; never a failed session.
      if (error instanceof ServiceError && error.code === "no_free_model") return;
      // A sign-in problem needs the user: the hold above retries, and the provider's one
      // sign-in item says what to run. The session stays open for when the login works.
      if (isSigninError(error)) return;
      if (!isTransientRunnerError(error) && session.status !== "failed") {
        this.deps.launcher.fail(id, `send-${Date.now()}`, error);
      }
    }
  }

  /**
   * Whether the session's checkout is known to be gone: recorded as removed, or (on the
   * machine that shares the runner's disk) no longer on disk. A remote runner's checkout
   * can't be checked from here; its own `cwd_missing` answer decides.
   */
  private workspaceMissing(session: Session): boolean {
    if (session.worktreeRemovedAt) return true;
    if (!session.worktreePath) return false;
    if (isRemoteRunner(this.runnerOf(session.id))) return false;
    return !existsSync(session.worktreePath);
  }

  /**
   * Recreate a session's worktree once, at the same path from its branch (§9), after it was
   * found gone. Records why first (so the removal is accounted for even when the recreate
   * fails) and clears it once the worktree is back. Never throws: the caller stops the
   * message with the reason instead.
   */
  private async recoverWorkspace(
    session: Session,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const path = session.worktreePath;
    const gone = path
      ? `The session's worktree at ${path} no longer exists.`
      : `The session's folder ${session.cwd} no longer exists.`;
    if (!path) {
      return {
        ok: false,
        reason: `${gone} It runs in a folder CodeDen does not manage, so it was not recreated. Restore the folder, then Retry.`,
      };
    }
    this.recovering.add(session.id);
    // The session that owns the checkout restores it; a dependant shares its record.
    const ids = [...new Set([session.workspace?.owner ?? session.id, session.id])];
    try {
      // Record what was found even when no recreate is possible, so the session says why
      // its checkout is gone instead of looking healthy.
      if (!session.worktreeRemovedAt || !session.workspace?.removedReason) {
        const at = new Date().toISOString();
        this.deps.repo.workspaceUpdate(ids, (s) => ({
          ...s,
          worktreeRemovedAt: s.worktreeRemovedAt ?? at,
          workspace: {
            ...s.workspace,
            removedReason: s.workspace?.removedReason ?? {
              at,
              reason: `${gone} Found while a message waited to be sent.`,
            },
          },
        }));
      }
      if (session.archivedAt) {
        return {
          ok: false,
          reason: `${gone} The session is archived, so it was not recreated. Unarchive it, then Retry.`,
        };
      }
      if (!session.branch) {
        return {
          ok: false,
          reason: `${gone} The session has no branch to recreate it from. Retry after restoring it, or archive the session.`,
        };
      }
      try {
        await this.deps.launcher.restoreWorktree(this.deps.repo.get(session.id));
      } catch (error) {
        return {
          ok: false,
          reason: `${gone} It could not be recreated from its branch: ${errorMessage(error)} Retry after fixing that, or archive the session.`,
        };
      }
      if (!isRemoteRunner(this.runnerOf(session.id)) && !existsSync(path)) {
        return {
          ok: false,
          reason: `${gone} It could not be recreated from its branch. Retry after restoring it, or archive the session.`,
        };
      }
      this.deps.repo.workspaceUpdate(ids, (s) =>
        s.workspace?.removedReason
          ? { ...s, workspace: { ...s.workspace, removedReason: undefined } }
          : s,
      );
      return { ok: true };
    } finally {
      this.recovering.delete(session.id);
    }
  }

  /** The hold on a session's queue delivery, for the tray; undefined when it is not held. */
  holdInfo(id: string): QueuedMessageHold | undefined {
    return this.holds.info(id);
  }

  /** The user took a limited session over (#89): the state ends, so messages go out again. */
  endLimited(id: string): void {
    if (!this.deps.repo.get(id).limited) return;
    if (this.deps.onLimitedTakeover) this.deps.onLimitedTakeover(id);
    else this.deps.repo.update(id, (s) => (s.limited ? { ...s, limited: null } : s));
  }

  /** An explicit send-now: drop a delivery hold so the queue is tried again now. */
  releaseQueueHold(id: string): void {
    this.holds.release(id);
  }

  /**
   * Settle a busy status that nothing is behind (no running turn, no open approval): close
   * what a lost turn end left open and go idle. Returns whether it settled. Only call this
   * where staleness is established, never in the fresh window after a send; `force` is for
   * when the runner itself said no turn is running.
   */
  settleStaleTurn(id: string, force = false): boolean {
    const session = this.deps.repo.find(id)?.session;
    if (!session || !BUSY.has(session.status)) return false;
    // `force` is for when the runner itself said no turn is running; otherwise a running
    // turn or an open request is a reason to keep the status.
    if (!force && this.hasLiveTurn(session)) return false;
    this.deps.log?.(`queue: ${id} was ${session.status} with no turn behind it; settling it`);
    // No turn to wait for: drop its place in the shared line too.
    this.deps.turnLimit?.forget(id);
    this.deps.repo.closeOrphanedTurns(id);
    this.deps.repo.update(id, (s) => (BUSY.has(s.status) ? { ...s, status: "idle" } : s));
    return true;
  }

  /**
   * Reconcile queued messages with the sessions and runners they wait on (the watchdog, on a
   * timer and after a restart). A settled session drains its queue even when the event that
   * would have nudged it was lost; a session that says a turn runs but whose runner has none
   * (a lost turn end) gets that turn closed and the queue goes. A really running turn is left
   * alone: its end delivers the queue. Never throws.
   */
  async reconcileQueued(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      // One runner.status per runner per pass: many sessions share a runner.
      const runners = new Map<string, Map<string, string> | null>();
      for (const id of this.deps.outbox.sessionsWithMessages()) {
        try {
          const found = this.deps.repo.find(id);
          if (!found) continue;
          const session = found.session;
          if (session.archivedAt || isArchivedRoleSession(session)) continue;
          if (session.limited || session.workspace?.waiting?.login) continue;
          if (inArchivedProject(this.deps.projects, session)) continue;
          if (FLUSHABLE.has(session.status)) {
            await this.flushOutbox(id);
            continue;
          }
          if (!BUSY.has(session.status)) continue;
          const next = this.deps.outbox.peek(id);
          if (!next || Date.now() - Date.parse(next.createdAt) < QUEUE_STALL_MS) continue;
          const hosted = await this.runnerSessions(session, runners);
          if (!hosted) continue;
          const state = hosted.get(id);
          // running: a real turn, its end delivers the queue. closing: the runner is ending it.
          if (state === "running" || state === "closing") continue;
          this.deps.log?.(
            `queue: ${id} says a turn runs but its runner has none (${state ?? "not hosted"}); closing it and delivering`,
          );
          this.settleStaleTurn(id);
          await this.flushOutbox(id);
        } catch (error) {
          this.deps.log?.(`queue: reconciling ${id}: ${errorMessage(error)}`);
        }
      }
    } finally {
      this.reconciling = false;
    }
  }

  /** The runner's sessions and their states, cached per runner for one reconciliation pass. */
  private async runnerSessions(
    session: Session,
    cache: Map<string, Map<string, string> | null>,
  ): Promise<Map<string, string> | null> {
    const runner = this.runnerOf(session.id);
    const key = runner.runnerId() ?? "";
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    let sessions: Map<string, string> | null = null;
    if (runner.isConnected()) {
      try {
        const status = await runner.request({ name: "runner.status" }, 10_000);
        sessions = new Map(status.sessions.map((s) => [s.sessionId, s.state]));
      } catch {
        sessions = null;
      }
    }
    cache.set(key, sessions);
    return sessions;
  }

  private waitForLogin(id: string, error: RunnerLoginRequired) {
    this.deps.repo.update(id, (s) => ({
      ...s,
      status: "idle",
      workspace: {
        ...s.workspace,
        loginSince: new Date().toISOString(),
        waiting: { reason: error.message, login: error.login, retryAt: new Date().toISOString() },
      },
    }));
  }
  /** A runner is ready again: retry the paused deliveries of its sessions (§4.2). */
  releaseOutboxes(which?: (sessionId: string) => boolean): void {
    this.holds.releaseAll(which);
  }

  /** A turn is on its way to the runner for this session (sent, the runner hasn't answered). */
  isDelivering(id: string): boolean {
    return this.delivering.has(id);
  }

  /**
   * A shared turn slot is free for this waiting session (#3): start its held launch, or deliver
   * its queued message. Called by `SharedTurnLimit`; a still-conflicting start keeps waiting.
   */
  onTurnSlot(id: string): void {
    const found = this.deps.repo.find(id);
    if (!found) return;
    const session = found.session;
    if (found.startMeta?.pending) {
      // A start that waited for conflicting work checks it again; a fork or handoff does not
      // (it continues its source, whose work key and scope it keeps).
      if (found.startMeta.queuedBehind.length > 0) {
        // The queue's own rule: a session later in it doesn't block this one, or two starts
        // waiting on each other would never begin.
        const queued = this.deps.repo.queued();
        const index = queued.findIndex((s) => s.id === id);
        const later = new Set(queued.slice(index + 1).map((s) => s.id));
        const queuedIds = new Set(queued.map((s) => s.id));
        const others = this.deps.repo
          .activeWork(session.projectId)
          .filter((w) => w.id !== id && !later.has(w.id));
        if (
          findConflicts(
            {
              workKey: session.workKey,
              scope:
                session.role === "agent" && !isFactorySession(session)
                  ? { ...session.scope, paths: undefined }
                  : session.scope,
            },
            others,
          ).length > 0
        )
          return;
        if (this.pathOverlapBlocked(session, queuedIds)) return;
      }
      this.startQueued(session);
      return;
    }
    if (this.deps.outbox.count(id) > 0) {
      void this.flushOutbox(id).catch(() => undefined);
      return;
    }
    this.deps.turnLimit?.forget(id);
  }

  /** A session's status settled (a turn ended or never started): pass its slot on (#3). */
  turnSettled(id: string): void {
    if (this.delivering.has(id) || this.launching.has(id)) return;
    this.deps.turnLimit?.release(id);
    // A turn that was rejected leaves nothing to serve: no phantom place in the line.
    this.forgetTurnWait(id);
  }

  /** The shared turn limit setting changed: read the machine again and retry waiting turns. */
  turnLimitChanged(): void {
    const limit = this.deps.turnLimit;
    if (!limit) return;
    void limit.sample().then(() => limit.pump());
  }

  /** Drop a turn wait with nothing left to start (its last queued message was deleted). */
  forgetTurnWait(id: string): void {
    // A lifecycle notification can arrive without a usable id after a restart or teardown.
    if (typeof id !== "string" || id === "") return;
    const found = this.deps.repo.find(id);
    if (!found || found.startMeta?.pending) return;
    if (this.deps.outbox.count(id) > 0) return;
    this.deps.turnLimit?.forget(id);
  }

  /**
   * Re-open a session whose turn was cut off by a runner restart and tell the agent to carry
   * on (§4.2). Resumes through the provider's resume token. A message already on its way
   * re-opens it (a PM or the factory wrote to it first), so nothing is sent: a second resume
   * would open the conversation twice.
   */
  async continueAfterRestart(id: string, text: string): Promise<void> {
    if (this.delivering.has(id)) return;
    const session = this.deps.repo.get(id);
    if (inArchivedProject(this.deps.projects, session) || isArchivedRoleSession(session)) return;
    const input: UserInput = { text, attachments: [], from: "codeden" };
    try {
      await this.sendNow(session, input, "codeden");
    } catch (error) {
      // No shared turn slot: keep the message in the queue, which the slot's release delivers.
      if (!isTurnLimitError(error)) throw error;
      this.deps.outbox.push(id, input, "codeden");
    }
  }

  sessionsWithQueuedMessages(): string[] {
    return this.deps.outbox.sessionsWithMessages();
  }

  hasOutbox(id: string): boolean {
    return this.deps.outbox.count(id) > 0;
  }

  /** Whether a turn is waiting to be served for this session: a message, a start or a launch. */
  hasPendingTurn(id: string): boolean {
    const found = this.deps.repo.find(id);
    // A pending start left on a stopped or archived session serves nothing: only a
    // session still about to start keeps its place (and its worktree).
    const mayStart = !found || NOT_STARTED.has(found.session.status);
    return (
      this.deps.outbox.count(id) > 0 ||
      this.launching.has(id) ||
      (mayStart && !!found?.startMeta?.pending)
    );
  }

  /**
   * Drop a session's queued messages from one sender (the factory withdrawing requests that no
   * longer apply). A message already taken out for delivery is gone from the queue and stays sent.
   * Returns how many were dropped.
   */
  dropQueued(id: string, from: QueueSender): number {
    const mine = this.deps.outbox.list(id).filter((m) => m.from === from);
    for (const m of mine) this.deps.outbox.remove(m, "dropped");
    return mine.length;
  }

  /** Take `from`'s queued messages with exactly this text out of the queue. */
  dropQueuedText(id: string, from: QueueSender, text: string): void {
    for (const m of this.deps.outbox.list(id)) {
      if (m.from === from && m.input.text === text) this.deps.outbox.remove(m, "dropped");
    }
  }

  // ---------------------------------------------------------------- internals

  /** Whether a busy status has something real behind it: a running turn or an open request. */
  private hasLiveTurn(session: Session): boolean {
    return this.deps.repo.hasRunningTurn(session.id) || this.deps.repo.hasOpenRequest(session.id);
  }

  /**
   * The session's model now may train in a blocking project, though it did not when the model
   * was chosen (#10). Null when the model is allowed, or was already may-train then.
   */
  private newlyMayTrain(session: Session): { name: string; message: string } | null {
    const project = this.projectOf(session);
    if (!project || !projectBlocksTraining(project)) return null;
    const provider = this.provider(session.provider, session.id);
    if (modelTrainingOf(provider, session.model) !== "may-train") return null;
    const chosen = this.deps.repo.find(session.id)?.startMeta?.modelTraining;
    if (chosen === "may-train") return null;
    const name = modelDisplayName(provider, session.model);
    return {
      name,
      message: `${name} now may train on what it is sent, and ${project.name} blocks models that may train. The message was not sent. Change the session's model, or allow open/free models for this project in Settings → General → Model data use (“Allow open/free models on private projects”).`,
    };
  }

  /** One inbox notice per session that its model newly may train (#10). */
  private warnModelMayTrain(session: Session, refusal: { name: string; message: string }): void {
    const now = new Date().toISOString();
    this.deps.inbox.put({
      id: `inbox:model-may-train:${session.id}`,
      kind: "message",
      status: "open",
      priority: "normal",
      notify: "failure",
      title: `${refusal.name} now may train on what it is sent`,
      body: `${refusal.message} Nothing was sent to it.`,
      projectId: session.projectId,
      sessionId: session.id,
      threadId: null,
      itemId: null,
      requestId: null,
      issue: null,
      pr: null,
      automationRunId: null,
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
      resolution: null,
    });
  }

  /**
   * Start a turn. Marks the session `delivering` before anything is awaited; messages queued
   * meanwhile are delivered once it is settled again (`flushIfSettled`). `isStopped` tells whether
   * the session was told to stop since the message was sent.
   */
  private async sendNow(
    session: Session,
    raw: UserInput,
    from: QueueSender,
    isStopped = this.stops.watch(session.id),
  ): Promise<void> {
    // Warn before sending to a model that newly may train (#10): refused here, before the runner.
    const newlyTraining = this.newlyMayTrain(session);
    if (newlyTraining) {
      this.warnModelMayTrain(session, newlyTraining);
      throw conflict(newlyTraining.message, "model_may_train");
    }
    // First send on a model that may train under the project's #81 opt-in (its label may have
    // turned since the model was chosen): record and log it once, whatever path chose it.
    this.noteMayTrainAllowed(session);
    if (this.deps.repo.moving(session.id))
      throw conflict("Workspace transition in progress. Retry when it finishes.", "workspace_busy");
    if (session.workspace?.releasing)
      throw conflict("Workspace release in progress", "workspace_busy");
    if (
      (session.worktreePath || session.workspace?.owner) &&
      session.cwd &&
      this.deps.repo.inFolder(session.cwd).some((other) => {
        if (other.id === session.id || !(isActiveSession(other) || this.delivering.has(other.id)))
          return false;
        // A delegate parent and its child share a folder on purpose (`delegate_task` with no
        // worktree of its own, #88) and message each other while both are active.
        const kin = startedByAgent(other, session.id) || startedByAgent(session, other.id);
        return !kin;
      })
    )
      throw conflict(
        "Another task is using this checkout. Wait for it to finish or fork it.",
        "workspace_busy",
      );
    // One of the shared slots across every project (#3), or a wait that says why and where.
    const turnLimit = this.deps.turnLimit;
    if (turnLimit && !turnLimit.admit(session)) throw turnLimitError(turnLimit.reason(session.id));
    this.delivering.add(session.id);
    try {
      // A new message takes over from a check run; the loop's own message comes after its run.
      await this.checkRuns?.cancel(session.id, "superseded");
      this.countChecksRound(session.id, raw, from);
      this.countGoalRound(session.id, raw, from);
      // A `/name` of a project skill becomes the skill's text before the provider sees it; a
      // name it doesn't know stays exactly as typed.
      const expanded = this.projectSkillInput(session, raw);
      const decorated = this.inputDecorator?.(session, expanded, from) ?? { input: expanded };
      try {
        await this.deliver(session, this.forRunner(session, decorated.input), isStopped);
      } catch (error) {
        decorated.failed?.(error);
        throw error;
      }
      decorated.delivered?.();
    } finally {
      this.delivering.delete(session.id);
      // Its slot passes on to the line before this session's own next message tries again.
      this.deps.turnLimit?.release(session.id);
      // The turn may have ended before the runner's answer: the flush its end triggered found
      // this delivery in flight and skipped, so nothing else would send what queued up.
      if (this.deps.outbox.count(session.id) > 0) this.flushIfSettled(session.id);
    }
  }

  /**
   * A `/name` message of a project skill, expanded from the session's checkout. A session on a
   * remote runner works in a folder this server can't read, so the project's own folder is
   * tried as the fallback (the `/` menu lists its skills there too).
   */
  private projectSkillInput(session: Session, input: UserInput): UserInput {
    let expanded = expandProjectSkill(session.cwd, input);
    const project = session.projectId ? this.deps.projects.get(session.projectId) : null;
    if (expanded === input && project) expanded = expandProjectSkill(project.path, input);
    const home = this.deps.workflowSkillsHome?.();
    if (expanded !== input || !home) return expanded;
    // A remote session's cwd isn't on this machine: look for overrides in the project's folder.
    const cwd = project && !existsSync(session.cwd) ? project.path : session.cwd;
    return expandWorkflowSkill(cwd, home, input);
  }

  /**
   * The goal loop's round count follows its own message on its way to the session (#85).
   * Only CodeDen's own messages count, and the count never goes down: a crafted
   * `goalRound` on a client message cannot reset the round cap.
   */
  private countGoalRound(id: string, input: UserInput, from: QueueSender): void {
    if (input.goalRound === undefined) return;
    if (from !== "codeden" && input.from !== "codeden") return;
    const round = input.goalRound;
    this.deps.repo.update(id, (s) =>
      s.goal && round > s.goal.round ? { ...s, goal: { ...s.goal, round } } : s,
    );
  }

  /** The checks loop's round count follows a message on its way to the session (`roundAfter`). */
  private countChecksRound(id: string, input: UserInput, from: QueueSender): void {
    const round = roundAfter(input, from);
    if (round === undefined) return;
    this.deps.repo.update(id, (s) => {
      const checks = s.checks && withRound(s.checks, round);
      return checks && checks !== s.checks ? { ...s, checks } : s;
    });
  }

  /**
   * Deliver the queue on the next tick if no turn is running: after a delivery (its turn may
   * already be over) or a refusal because a turn was running (that turn may have ended before
   * the refusal was handled). Otherwise the end of the turn delivers it (`SessionLifecycle`).
   * It runs after the caller's error handling, so a delivery pause (`OutboxHolds`) set there
   * still applies.
   */
  private flushIfSettled(id: string): void {
    const status = this.deps.repo.find(id)?.session.status;
    if (!status || !FLUSHABLE.has(status)) return;
    setImmediate(() => void this.flushOutbox(id).catch(() => undefined));
  }

  /**
   * Hand one turn to the runner with the wait and the send on separate deadlines (#280): the
   * runner's checkpoint chain can hold a send for long under load, and that wait is not the
   * send's time. The wait allowance is armed first; when the runner reports the send begun,
   * the deadline is re-armed for the send itself. Each phase sizes from its own measured
   * latency, so a slow checkpoint never eats the send's budget.
   */
  private async sendWithBudget(
    runner: RunnerPort,
    session: Session,
    input: UserInput,
  ): Promise<void> {
    const activeSends = this.delivering.size + this.launching.size;
    const cores = availableParallelism();
    const waitBudget = adaptiveSessionSendBudgetMs({
      measuredP95Ms: this.sendWaitLatency.p95(),
      activeSends,
      cores,
    });
    const sendBudget = adaptiveSessionSendBudgetMs({
      measuredP95Ms: this.sendLatency.p95(),
      activeSends,
      cores,
    });
    const startedAt = Date.now();
    let waitedMs: number | undefined;
    let dequeuedAt: number | undefined;
    try {
      await runner.request({ name: "session.send", sessionId: session.id, input }, waitBudget, {
        rearmOnProgressMs: sendBudget,
        onProgress: (progress) => {
          waitedMs = progress.waitedMs;
          dequeuedAt = Date.now();
        },
      });
    } finally {
      // Each phase's own measurement sizes it next time; a send that never dequeued was all wait.
      if (dequeuedAt !== undefined) {
        this.sendWaitLatency.push(waitedMs ?? 0);
        this.sendLatency.push(Date.now() - dequeuedAt);
      } else {
        this.sendWaitLatency.push(Date.now() - startedAt);
      }
    }
  }

  /** Hand a turn's input to the runner, resuming the session when it no longer hosts it. */
  private async deliver(
    session: Session,
    input: UserInput,
    isStopped: () => boolean,
  ): Promise<void> {
    await this.stops.over(session.id);
    if (isStopped()) throw new StoppedMeanwhile();
    session = this.deps.repo.get(session.id);
    const sandboxes = this.deps.sandboxes;
    sandboxes?.assertPlacement?.(session);
    if (session.worktreeRemovedAt && session.workspace?.backup)
      session = (await this.deps.launcher.restoreWorktree(session)).session;
    if (
      sandboxes?.power &&
      sandboxes.recordFor?.(session) &&
      (session.workspace?.paused || !this.runnerOf(session.id).isConnected())
    ) {
      await sandboxes.power(session, true);
      this.deps.repo.workspaceUpdate([session.id], (s) => ({
        ...s,
        workspace: { ...s.workspace, paused: false },
      }));
    }
    const runner = this.runnerOf(session.id);
    await applyPendingConfig(this.deps.repo, runner, session);
    const previous = session.status;
    const turnsBefore = this.deps.repo.turnCount(session.id);
    // Messaging an archived agent session brings it back; an archived role session never gets
    // here (`send` refuses it) and would stay archived.
    this.deps.repo.update(session.id, (s) => ({
      ...s,
      status: "running",
      endedAt: null,
      archivedAt: s.role === "agent" ? null : (s.archivedAt ?? null),
    }));
    try {
      // Cleanup removed the worktree (§9), or a container session's start failed and took its
      // container with it: make it again, then resume through the provider.
      if (session.worktreeRemovedAt || this.needsSandbox(session)) {
        await this.deps.launcher.resume(this.deps.repo.get(session.id), input, isStopped);
        return;
      }
      // A new turn on a runner draining for a restart keeps it from ever emptying (it waits out
      // its whole timeout, then interrupts) and runs on the old version: wait for the new one.
      if (runner.isDraining?.()) {
        throw new ServiceError(
          503,
          "draining",
          "The runner is restarting. The message is sent when it is ready.",
        );
      }
      try {
        await this.sendWithBudget(runner, session, input);
      } catch (error) {
        // The runner no longer hosts it (restart, stopped): resume through the provider.
        if (runnerErrorCode(error) !== "unknown_session") throw error;
        runsAnew(this.deps.repo, session.id, isStopped);
        await this.deps.launcher.resume(this.deps.repo.get(session.id), input, isStopped);
      }
    } catch (error) {
      // The runner answered too late (or the link dropped), but the turn this input started
      // already reached the server: it was delivered. Undoing it would show the session idle
      // under a running turn and send the message a second time (#657).
      if (mayHaveStarted(error) && this.deps.repo.turnCount(session.id) > turnsBefore) return;
      // Refused because the provider is running a turn: the session is running, so it stays so
      // and that turn's end delivers what waits. Anything else: back to how it was.
      if (!isTurnRunningError(error)) {
        this.deps.repo.update(session.id, (s) =>
          s.status === "running" ? { ...s, status: previous } : s,
        );
      }
      throw toServiceError(error);
    }
  }

  /**
   * Queue a message; `at` is a place reserved for it earlier (`Outbox.reserve`). A message from
   * CodeDen's own senders (a PM, the orchestrator, an automation…) that is already waiting
   * word for word from the same sender is not queued twice: the waiting one carries it (#657).
   * The user's messages are always queued.
   */
  private enqueue(
    id: string,
    input: UserInput,
    from: QueueSender,
    at?: string,
  ): SendMessageResponse {
    const session = this.deps.repo.get(id);
    const stored = this.externalize(session, input);
    const waiting =
      from !== "user" &&
      this.deps.outbox.list(id).some((m) => m.from === from && isDeepStrictEqual(m.input, stored));
    if (!waiting) this.deps.outbox.push(id, stored, from, at);
    return { status: "queued" };
  }

  /** Pasted images and files saved as artifacts: the form CodeDen stores (queued messages). */
  private externalize(session: Session, input: UserInput): UserInput {
    return this.deps.artifacts.externalizeAttachments(input, {
      sessionId: session.id,
      projectId: session.projectId,
    });
  }

  /**
   * The input with its uploads stored, when it names any: an upload is taken once, so a path
   * that may hand it to the runner and then fall back to the queue keeps this stored form.
   */
  private storable(session: Session, input: UserInput): UserInput {
    return input.attachments.some((a) => a.source?.type === "upload")
      ? this.externalize(session, input)
      : input;
  }

  /**
   * Input handed to the runner: artifacts resolved to the file paths providers read, only the
   * session's own (and its project's shared ones, from a conflicting start).
   */
  private forRunner(session: Session, input: UserInput): UserInput {
    return this.deps.artifacts.resolveAttachments(this.externalize(session, input), {
      sessionId: session.id,
      projectId: session.projectId,
    });
  }

  private launchInBackground(
    id: string,
    input: UserInput | undefined,
    workspace: WorkspaceRequest,
    fork?: LaunchFork,
    attempts?: number,
  ) {
    if (this.launching.has(id)) return;
    const session = this.deps.repo.get(id);
    const prepared = input ? this.forRunner(session, input) : undefined;
    const isStopped = this.stops.watch(id);
    // Recorded before the launch runs: its admission (synchronous) must already see a launch
    // pending, or the turn limit drops the start it is admitting (#459).
    const launch = Promise.withResolvers<void>();
    this.launching.set(id, launch.promise);
    this.launchAdmitted(id, prepared, workspace, isStopped, fork, attempts)
      .finally(() => this.launching.delete(id))
      .then(launch.resolve, launch.reject);
  }

  /**
   * Launch once a shared turn slot is free (#3). Without one the start stays queued, with its
   * plan kept in `pending`, and says why and its place in line; a slot's release starts it.
   */
  private async launchAdmitted(
    id: string,
    input: UserInput | undefined,
    workspace: WorkspaceRequest,
    isStopped: () => boolean,
    fork?: LaunchFork,
    attempts?: number,
  ): Promise<void> {
    // A launch with nothing to run (no message, no handoff brief) starts no turn: no slot.
    const turn = input !== undefined || !!this.deps.repo.find(id)?.startMeta?.handoffBrief;
    if (turn && !this.deps.turnLimit?.admit(this.deps.repo.get(id))) {
      this.holdStart(id, input, workspace, fork);
      return;
    }
    try {
      await this.deps.launcher.launch(id, {
        input,
        workspace,
        isStopped,
        ...(fork ? { fork } : {}),
        ...(attempts ? { attempts } : {}),
      });
    } finally {
      if (turn) this.deps.turnLimit?.release(id);
    }
  }

  /** Keep a start held by the shared turn limit: its plan waits in `pending` for a slot. */
  private holdStart(
    id: string,
    input: UserInput | undefined,
    workspace: WorkspaceRequest,
    fork?: LaunchFork,
  ): void {
    const session = this.deps.repo.get(id);
    this.deps.repo.setStartMeta(id, (m) => ({
      ...(m ?? fallbackMeta()),
      pending: {
        ...m?.pending,
        ...(input ? { input: this.externalize(session, input) } : {}),
        workspace,
        ...(fork ? { fork } : {}),
      },
    }));
    this.deps.repo.update(id, (s) => (s.status === "queued" ? s : { ...s, status: "queued" }));
  }

  /** A session of a `docker` project that has no container (its start failed). */
  private needsSandbox(session: Session): boolean {
    const sandboxes = this.deps.sandboxes;
    if (!sandboxes || session.runnerId) return false;
    try {
      return sandboxes.wants(
        session,
        session.projectId ? this.deps.projects.get(session.projectId) : null,
      );
    } catch {
      return false;
    }
  }

  /** The runner that hosts this session (`sessions.runnerId`, else the home runner). */
  private runnerOf(sessionId: string): RunnerPort {
    return runnerForSession(this.deps, sessionId);
  }

  /** A provider as loaded by the session's runner, or the home runner's without a session. */
  private provider(id: string, sessionId?: string): ProviderInfo | undefined {
    const runner = sessionId ? this.runnerOf(sessionId) : this.deps.runner;
    return runner.providers().find((p) => p.id === id);
  }

  /**
   * Whether a session's model is known to may train on what it is sent (#10), read fresh from
   * its runner's provider list: group sharing consults it at read time, never from a snapshot.
   */
  modelMayTrain(sessionId: string): boolean {
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return false;
    return (
      modelTrainingOf(this.provider(session.provider, sessionId), session.model) === "may-train"
    );
  }

  /**
   * A new session's provider. One turned off in Settings → Providers is never chosen, and in a
   * project that blocks models that may train neither is a provider whose model may train when
   * the choice was automatic (#10): it is skipped, and when none is left the start waits.
   *
   * The free-models-only directive is read over the UNION of the loaded providers
   * (`freeProvider`): a configured provider with no free model gives way to any that has one.
   * With no free model anywhere the start keeps a provider that can gain one and waits (the
   * launcher queues it with backoff); it is never refused for that.
   */
  private resolveProvider(req: StartSessionRequest, project: Project | null): string {
    const projectDefault = project ? projectDefaultProvider(project) : null;
    const loadedProviders = this.deps.runner.providers();
    const loaded = loadedProviders.map((p) => p.id);
    const { disabled } = this.deps.settings.get().providers;
    const connected =
      this.deps.settings.get().worktrees.remoteOnly === "off" && this.deps.runner.isConnected();
    if (req.provider && req.provider !== "auto") {
      if (disabled.includes(req.provider)) {
        throw badRequest(
          `Provider ${req.provider} is turned off in Settings → Providers. Turn it on to start sessions on it.`,
          "provider_disabled",
        );
      }
      if (connected && !loaded.includes(req.provider)) {
        throw badRequest(
          `Provider ${req.provider} is not available. Loaded providers: ${loaded.join(", ") || "none"}`,
          "unknown_provider",
        );
      }
      return req.provider;
    }
    const freeOf = (configured: string) =>
      freeProvider(loadedProviders, configured, {
        allow: (p, m) => modelAllowed(project, p, m.id),
      }) ?? configured;
    if (project && projectBlocksTraining(project)) {
      const configured = this.configuredAllowed(req, project, projectDefault, disabled, connected);
      if (configured) return freeOf(configured);
    } else {
      const configured = this.configuredProvider(req.role, projectDefault);
      if (configured) return freeOf(configured);
    }
    // Before the runner has listed its providers, take the first preferred one that's switched
    // on: a turned-off Claude must not read as "every provider is turned off".
    const order = autoOrder(loaded.length > 0 ? loaded : AUTO_ORDER).filter(
      (id) => !disabled.includes(id),
    );
    const able = order.filter(
      (id) =>
        // The owner's free-models-only directive: Auto skips a provider with no free model
        // (once the catalog is known), so it lands on one that can actually run.
        (loadedProviders.length === 0 || hasFreeModel(loadedProviders, id)) &&
        modelAllowed(
          project,
          loadedProviders.find((p) => p.id === id),
          null,
        ),
    );
    // One that can work, over the first by name. With none, its error says what is missing.
    const ready = this.deps.ready?.();
    const auto = able.find((id) => ready?.has(id)) ?? able[0];
    if (auto) return auto;
    if (order.length > 0 && loadedProviders.length > 0) {
      // No free model anywhere right now: wait on the provider that serves the free tier, so
      // the retry starts there once one is listed.
      return order.includes(OPENCODE_PROVIDER_ID) ? OPENCODE_PROVIDER_ID : (order[0] as string);
    }
    if (project && projectBlocksTraining(project) && order.length > 0) {
      throw conflict(
        `No provider can take ${project.name} yet: every available provider's default model may train on what it is sent, and the project blocks models that may train. Wait for a provider whose default model does not may train, sign in to one, or allow open/free models for this project in Settings → General → Model data use (“Allow open/free models on private projects”).`,
        "model_may_train",
      );
    }
    throw badRequest(
      "Every provider is turned off in Settings → Providers. Turn one on to start a session.",
      "provider_disabled",
    );
  }

  /**
   * The configured provider (the project's default, else the role's) whose model may run in a
   * blocking project: its chosen model when it names one, else its default model (#10).
   */
  private configuredAllowed(
    req: StartSessionRequest,
    project: Project,
    projectDefault: string | null,
    disabled: readonly string[],
    connected: boolean,
  ): string | null {
    const loaded = this.deps.runner.providers();
    const roleDefault = this.deps.settings.get().providers[req.role];
    const candidates: { provider: string; model: string | null }[] = [];
    if (projectDefault) candidates.push({ provider: projectDefault, model: project.defaultModel });
    if (roleDefault.provider !== "auto")
      candidates.push({ provider: roleDefault.provider, model: roleDefault.model });
    for (const candidate of candidates) {
      if (disabled.includes(candidate.provider)) continue;
      if (connected && !loaded.some((p) => p.id === candidate.provider)) continue;
      const info = loaded.find((p) => p.id === candidate.provider);
      if (!modelAllowed(project, info, candidate.model)) continue;
      return candidate.provider;
    }
    return null;
  }

  /**
   * The provider that settings name for a role's new sessions: the project's default, else the
   * role's (`settings.providers.<role>`). Null when both leave it to Auto, or name a provider
   * the connected runner doesn't have or that is turned off in Settings.
   */
  configuredProvider(role: Session["role"], projectDefault: string | null): string | null {
    const available = this.deps.runner.providers().map((p) => p.id);
    const connected =
      this.deps.settings.get().worktrees.remoteOnly === "off" && this.deps.runner.isConnected();
    const { providers } = this.deps.settings.get();
    const roleDefault = providers[role].provider;
    for (const choice of [projectDefault, roleDefault === "auto" ? null : roleDefault]) {
      if (!choice || providers.disabled.includes(choice)) continue;
      if (!connected || available.includes(choice)) return choice;
    }
    return null;
  }

  private buildSession(
    req: StartSessionRequest,
    project: ReturnType<ProjectService["get"]> | null,
    work: { purpose: string; workKey: string; scope: Session["scope"]; queued: boolean },
  ): { session: Session; freeWait: { reason: string; retryAt: string } | null } {
    const settings = this.deps.settings.get();
    const now = new Date().toISOString();
    const provider = this.resolveProvider(req, project);
    const preset: RoleDefaults =
      req.role === "agent" &&
      project?.defaultProvider === provider &&
      (project.defaultModel || project.defaultEffort || project.defaultSpeed)
        ? {
            provider,
            model: project.defaultModel,
            effort: project.defaultEffort,
            speed: project.defaultSpeed,
            models: [],
          }
        : settings.providers[req.role];
    const defaults = req.providerDefaults
      ? { model: null, effort: null }
      : roleModelDefaults(preset, provider, this.provider(provider));
    // An automatic choice whose default model may train falls back to the provider's own
    // default (already checked by `resolveProvider`); an explicit model is refused below (#10).
    let model = req.model ?? defaults.model;
    let effort = req.effort ?? defaults.effort;
    // "default" is the picker's id for the provider's own default, not a model name.
    if (model === "default") model = null;
    // Resolve the asked model inside its own provider first (a short id like "hy4-flash-free"
    // is matched there, never globally), and record the full id. Ambiguous or unknown short
    // ids are refused with the full references, never silently replaced by another model.
    const providerInfo = this.provider(provider);
    if (model && providerInfo && providerInfo.models.length > 0) {
      const resolved = resolveModel([providerInfo], { provider, model });
      if (resolved.ok) model = resolved.model;
      else if (resolved.kind === "ambiguous" || !model.includes("/"))
        throw badRequest(resolved.message, "unknown_model");
    }
    if (!req.model && model && !modelAllowed(project, this.provider(provider), model)) {
      model = null;
      effort = null;
    }
    assertModelAllowed(project, this.provider(provider), model);
    // The owner's free-models-only directive: every new session passes here (a person's, an
    // automation's, a delegate child's, the factory's), so the live-catalog allowlist is
    // applied once. A blocked model falls to the next free model of the same provider, never
    // to a paid one or another provider. With no free model left the session is created queued
    // with the reason and retried by the start queue; it never fails for that.
    // Before the runner reports any provider, or before it has listed this one's models,
    // there is no catalog to judge, so the start keeps its old behaviour (it queues or the
    // launcher checks the live catalog again before the session reaches the provider).
    let freeWait: { reason: string; retryAt: string } | null = null;
    const catalog = this.deps.runner.providers();
    if (catalog.length > 0 && (this.provider(provider)?.models.length ?? 0) > 0) {
      const free = nextFreeModel(
        catalog,
        { provider, model },
        {
          allow: (p, m) => modelAllowed(project, p, m.id),
          approvedPaidModels: this.deps.settings.get().providers.approvedPaidModels,
        },
      );
      // The requested model stays on the record (a queued session shows exactly what was
      // asked). The launcher re-resolves it against the live catalog at start, free-only,
      // and records why when it has to move (startMeta.modelFallback).
      if (!free.ok) {
        freeWait = {
          reason: `No free model is available on ${this.provider(provider)?.displayName ?? provider} right now. Agents may only use free models from OpenCode, OpenCode Go and the providers set up in Pi; this session starts automatically when one is listed.`,
          retryAt: new Date(Date.now() + FREE_MODEL_WAIT_MS).toISOString(),
        };
      }
    }
    const autonomy = allowedLevel(
      req.autonomy ?? project?.autonomy ?? settings.autonomy.default,
      req,
    );
    // A `docker` project's sessions run in containers, which no provider credentials reach yet.
    this.deps.sandboxes?.assertStartable(req.role, project, this.provider(provider));
    const boxIdentity = this.deps.sandboxes?.identityFor?.(req, project, this.provider(provider));
    this.assertReadOnlySupported(req.role, provider, autonomy);
    if (req.speed) assertSpeed(this.provider(provider), model, req.speed);
    // Either value is refused where plan mode doesn't exist, as for PATCH.
    if (req.planMode !== undefined) this.assertPlanModeSupported(req.role, provider);
    const session: Session = {
      id: randomUUID(),
      projectId: req.projectId,
      role: req.role,
      parentSessionId: req.parentSessionId ?? null,
      startedBy: req.startedBy,
      ...(boxIdentity ? { boxIdentity } : {}),
      purpose: work.purpose,
      workKey: work.workKey,
      scope: work.scope,
      progress: null,
      title: req.title ?? null,
      provider,
      model,
      effort,
      speed:
        req.speed !== undefined
          ? req.speed
          : preset.provider === provider && (!req.model || req.model === preset.model)
            ? supportedSpeed(this.provider(provider), defaults.model, preset.speed)
            : null,
      autonomy,
      planMode: req.planMode ?? false,
      // The opt-in PR watch (#93) applies to agent sessions in a GitHub project; the watch
      // service's own gate decides the rest (user-started work, archived, ...).
      ...(req.role === "agent" && req.prWatch !== undefined ? { prWatch: req.prWatch } : {}),
      ...(req.largeContext ? { largeContext: true } : {}),
      // Frozen now, from the project's own folder (§9 Project checks).
      checks: freezeChecks(project?.path, req.role, {
        untilPass: req.untilChecksPass,
        maxRounds: req.checkRounds,
      }),
      // A verified goal from the first turn on (#85).
      ...(req.goal ? { goal: newSessionGoal(req.goal, now) } : {}),
      appTest: freezeAppTest(project?.path, req.role),
      status: work.queued || freeWait ? "queued" : "starting",
      cwd: project?.path ?? ".",
      worktreePath: null,
      branch: null,
      baseBranch: null,
      issue: req.issue ?? null,
      pr: null,
      resumeToken: null,
      runnerId: null,
      automationRunId: null,
      rootThreadId: null,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
    };
    return { session, freeWait };
  }

  private missing(id: string): never {
    throw new ServiceError(404, "session_not_found", `No session ${id}`);
  }
}

/**
 * The model and effort a new session takes from its role's defaults (Settings > Providers):
 * only on the role's own provider, whose model they name. A session on any other provider (a
 * cross-provider reviewer, a fallback builder, a start naming only a provider) gets null, that
 * provider's own default model and effort. The effort is left out where the provider has none.
 */
function roleModelDefaults(
  defaults: RoleDefaults,
  provider: string,
  info: ProviderInfo | undefined,
): Pick<Session, "model" | "effort"> {
  if (defaults.provider !== provider) return { model: null, effort: null };
  // An unknown provider (runner not connected yet) is let through, as for plan mode.
  const hasEffort = info?.capabilities.reasoningEffort ?? true;
  return { model: defaults.model, effort: hasEffort ? defaults.effort : null };
}

/** Whether `child` is a delegate child of `parentId` (#88), for the shared-checkout guard. */
function startedByAgent(child: Session, parentId: string): boolean {
  return child.parentSessionId === parentId && child.startedBy.kind === "agent";
}

function fallbackMeta(): StoredStartMeta {
  return { workspaceMode: "worktree", workspaceFallback: null, forced: null, queuedBehind: [] };
}

/** Only allow an explicit speed for a model the runner advertises it on. */
function assertSpeed(
  provider: ProviderInfo | undefined,
  model: string | null,
  speed: NonNullable<Session["speed"]>,
) {
  if (!supportedSpeed(provider, model, speed)) {
    throw badRequest(
      "This model does not offer the selected speed. Refresh models and try again.",
      "speed_unsupported",
    );
  }
}
