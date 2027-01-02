import { randomUUID } from "node:crypto";
import {
  type ConflictRecord,
  type ErrorInfo,
  type InboxItem,
  isActiveSession,
  messageFrom,
  type Notice,
  type Overview,
  type ProjectStatus,
  type QueueSender,
  type RawEventEnvelope,
  type RoleMessageResponse,
  type Session,
  type UserInput,
  type UserRequestRef,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import type { SettingsStore } from "../../settings-store";
import type { ArtifactService } from "../artifacts";
import { isValidTimezone, machineTimezone } from "../automations/cron";
import { errorMessage } from "../errors";
import type { TrustedAuthors } from "../github/review-trust";
import type { InboxService } from "../inbox-service";
import type { ProjectService } from "../projects/project-service";
import type { RunnerPort } from "../runner-port";
import { inArchivedProject } from "../sessions/archived-project";
import { mayHaveStarted } from "../sessions/input-decorator";
import type { SessionRepo } from "../sessions/repo";
import type { SessionService } from "../sessions/session-service";
import { type AskOutcome, askMarker, finalAssistantMessage, PmAsks } from "./asks";
import { NoticeCards } from "./cards";
import { ConflictService } from "./conflicts";
import { NoticeDelivery } from "./delivery";
import {
  buildProjectStatus,
  dayAgo,
  renderOverviewDigest,
  renderProjectDigest,
  type ShownInDen,
  sharedWork,
} from "./digest";
import { deriveGithubNotices, GITHUB_NOTICE_EVENTS } from "./github-notices";
import { type HeldMessage, LoopGuard, type MessageOrigin, turnOriginsIn } from "./loop-guard";
import { ProjectNotes } from "./notes";
import {
  deriveNotices,
  formServerOf,
  isRepeatFailure,
  type NoticeDraft,
  NoticeStore,
} from "./notices";
import {
  type AutomationPort,
  type GithubPort,
  UnavailableAutomationPort,
  UnavailableGithubPort,
} from "./ports";
import { ProjectGroupsService } from "./project-groups";
import { Reminders } from "./reminders";
import { RoleLimitSwitch } from "./role-limit-switch";
import { type OrchestrationRole, RoleSessions } from "./role-sessions";
import { SendOnceService } from "./send-once";
import { UserRequests } from "./user-requests";
import { type WakeResult, WakeScheduler, type WakeSchedulerOptions } from "./wake-scheduler";

export interface OrchestrationOptions {
  wake?: WakeSchedulerOptions;
  /** Default `ask_pm` wait (3 minutes). */
  askTimeoutMs?: number;
  /** Waits before waking a role session again after a failed turn (`NoticeDelivery`). */
  failedTurnRetryMs?: number[];
  /** Shortest `schedule_wakeup` wait (default 1 minute). */
  wakeupMinDelayMs?: number;
}

export interface OrchestrationDeps {
  db: Db;
  store: EventStore;
  repo: SessionRepo;
  sessions: SessionService;
  projects: ProjectService;
  inbox: InboxService;
  settings: Pick<SettingsStore, "get">;
  /** The home runner, whose providers the orchestrator and the PMs can run on. */
  runner: Pick<RunnerPort, "isConnected" | "providers">;
  /** Saves the pasted images of a conflicting start before it is recorded. */
  artifacts: Pick<ArtifactService, "externalizeAttachments">;
  github?: GithubPort;
  /** The project's trusted authors, whose PR reviews count without write access. Default: none. */
  trustedAuthors?: TrustedAuthors;
  automation?: AutomationPort;
  /** The user's IANA timezone (the usage settings', else the machine's). Default: the machine's. */
  timezone?: () => string;
  /** Ids of the providers ready for new work (installed, signed in), for a role's fallback. */
  readyProviders?: () => Promise<string[]>;
  /** Enter the Limited state when no model and no reset time are available (#502). */
  enterLimited?: (
    sessionId: string,
    entry: { turnId: string; error: ErrorInfo; cause: "no_reset"; retries: number },
  ) => void;
  /** The global per-model health registry (#80); without it, no probing or switching up. */
  modelHealth?: import("./model-health").ModelHealth;
  /** A cheap health probe of one target (#80), wired from the runner in `container.ts`. */
  healthProbe?: (target: import("./role-fallback").ModelTarget) => Promise<boolean | undefined>;
  /** The factory loop of a project, for the status digest (null outside the factory modes). */
  factoryLoop?: (projectId: string) => ProjectStatus["factory"];
  options?: OrchestrationOptions;
  log?: (message: string) => void;
}

const WAKE_TEXT =
  "Automatic wake-up for the updates above. Act on anything that needs it; otherwise reply in one short line.";

/**
 * Supervisor tick: detects silent running turns (turns with no command progress), nudges them,
 * then interrupts and retries them on another provider. Runs periodically to prevent agents
 * from getting stuck indefinitely.
 */
export interface SupervisorTickOptions {
  /** Milliseconds between tick runs (default 60_000 = 60 s). */
  tickMs?: number;
  /** Milliseconds a turn can run without progress before being considered silent (default 300_000 = 5 min). */
  silentThresholdMs?: number;
  /** Milliseconds to wait before retrying on another provider (default 10_000 = 10 s). */
  retryDelayMs?: number;
}

/** Result of a single supervisor tick run on one session. */
interface TickResult {
  /** True if the turn was nudge/interrupted. */
  acted: boolean;
  /** Reason for the action taken. */
  reason: string; /**
   * Whether the turn was interrupted and retried on another provider. */
  retriedOnProvider: string | null;
}

/**
 * Orchestration (§8): the orchestrator and PM sessions, the status digest injected on every
 * wake, typed notices batched into debounced wakes with a loop guard, PM <-> orchestrator
 * messaging (`ask_pm` waits for the answer), persisted conflicts and project notes.
 */
export class OrchestrationService {
  readonly roles: RoleSessions;
  readonly notices: NoticeStore;
  readonly conflicts: ConflictService;
  readonly notes: ProjectNotes;
  readonly asks: PmAsks;
  readonly github: GithubPort;
  readonly automation: AutomationPort;
  readonly wakes: WakeScheduler;
  readonly loops: LoopGuard;
  /** Which of the user's messages to the orchestrator an issue was filed for. */
  readonly requests: UserRequests;
  readonly reminders: Reminders;
  /** Control page "Send once": split, preview, send and track one instruction across projects. */
  readonly sendOnce: SendOnceService;
  /** Control page project groups (#34): the owner's organisation of related projects. */
  readonly groups: ProjectGroupsService;
  private readonly cards: NoticeCards;
  private readonly delivery: NoticeDelivery;
  /** Moves a role to another provider when its own hits its usage limit (§8.1). */
  private readonly limits: RoleLimitSwitch;
  private unsubscribe: (() => void) | undefined;
  private tickTimer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: OrchestrationDeps) {
    this.roles = new RoleSessions({
      ...deps,
      // An `ask_pm` whose question moved with the queue gets its answer from the new session.
      onMoved: (from, to, why) => {
        this.asks.retarget(from.id, to.id);
        this.limits.moved(from, to, why);
      },
    });
    this.limits = new RoleLimitSwitch({
      ...deps,
      enterLimited: deps.enterLimited,
      roles: this.roles,
      ready: deps.readyProviders,
      health: deps.modelHealth,
      probe: deps.healthProbe,
      timezone: () => this.timezone(),
    });
    this.notices = new NoticeStore(deps.db, deps.store);
    this.cards = new NoticeCards(deps.store);
    this.notes = new ProjectNotes(deps.projects);
    this.github = deps.github ?? new UnavailableGithubPort();
    this.automation = deps.automation ?? new UnavailableAutomationPort();
    this.conflicts = new ConflictService({
      ...deps,
      onRecorded: (record) => this.onConflict(record),
    });
    this.asks = new PmAsks({
      db: deps.db,
      session: (id) => deps.repo.find(id)?.session,
      onLateReply: (reply) =>
        this.postToOrchestrator(
          reply.projectId,
          reply.pmSessionId,
          `Answer to your earlier ask_pm question:\n${reply.text}`,
          false,
          `pm.message:ask:${reply.askId}`,
        ),
    });
    this.wakes = new WakeScheduler((key) => this.fire(key), {
      ...deps.options?.wake,
      onSuppressed: (key, until) =>
        deps.log?.(
          `orchestration: loop guard holds wakes for ${key} until ${new Date(until).toISOString()}`,
        ),
      onGaveUp: (key) =>
        deps.log?.(
          `orchestration: ${key} stayed busy; its notices wait for its next message or notice`,
        ),
    });
    this.loops = new LoopGuard({
      wakes: this.wakes,
      notices: this.notices,
      wakePm: (projectId) => this.fire(wakeKey("pm", projectId)),
      turnOrigins: turnOriginsIn(deps.repo),
      options: deps.options?.wake,
      log: deps.log,
    });
    this.requests = new UserRequests({ ...deps, loops: this.loops });
    this.delivery = new NoticeDelivery({
      db: deps.db,
      notices: this.notices,
      cards: this.cards,
      wakes: this.wakes,
      digestFor: (session) => this.digestFor(session),
      projectName: (id) => this.projectName(id),
      session: (id) => deps.repo.find(id)?.session,
      projectIds: () => deps.projects.list().flatMap((p) => (p.archivedAt ? [] : [p.id])),
      retryDelaysMs: deps.options?.failedTurnRetryMs,
      log: deps.log,
    });
    const minDelayMs = deps.options?.wakeupMinDelayMs;
    this.reminders = new Reminders({ notices: this.notices, wakes: this.wakes, minDelayMs });
    this.sendOnce = new SendOnceService({
      db: deps.db,
      store: deps.store,
      projects: deps.projects,
      sessions: deps.sessions,
      repo: deps.repo,
    });
    this.groups = new ProjectGroupsService({
      db: deps.db,
      store: deps.store,
      projects: deps.projects,
      sendOnce: this.sendOnce,
      statusFor: (projectId) => this.projectStatus(projectId),
      log: deps.log,
    });
  }

  start(): void {
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
    this.deps.sessions.setInputDecorator((session, input, from) => {
      // Who the turn is from counts once the runner takes it (the loop guard, #137).
      const turn = this.loops.beginTurn(session, from, input);
      this.limits.sending(session, input, from);
      try {
        // The status digest and undelivered notices, fresh at send time (§8.4, `NoticeDelivery`).
        const decorated = this.delivery.decorate(session, input);
        return {
          input: decorated.input,
          delivered: () => {
            decorated.delivered?.();
            turn.accepted();
          },
          failed: (error) => {
            decorated.failed?.(error);
            turn.failed(mayHaveStarted(error));
          },
        };
      } catch (error) {
        // Nothing was sent.
        turn.failed(false);
        throw error;
      }
    });
    this.delivery.rearm();
    this.reminders.start();
    this.limits.startHealth();
  }

  stop(): void {
    this.unsubscribe?.();
    this.limits.dispose();
    this.wakes.dispose();
    this.loops.dispose();
    this.delivery.dispose();
    this.reminders.dispose();
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
  }

  /**
   * Start the supervisor tick that periodically checks for silent running turns.
   * A turn is considered "silent" when it has run for `silentThresholdMs` without
   * making progress (no report_progress calls, no command activity). When detected, the tick
   * interrupts the turn and retries it on another provider if available.
   *
   * Tick options:
   * - tickMs: Milliseconds between tick runs (default 60_000 = 60 s)
   * - silentThresholdMs: Milliseconds a turn can run without progress before being considered silent (default 300_000 = 5 min)
   * - retryDelayMs: Milliseconds to wait before retrying on another provider (default 10_000 = 10 s)
   */
  startSupervisorTick(options: SupervisorTickOptions = {}): void {
    const tickMs = options.tickMs ?? 60_000;
    const silentThresholdMs = options.silentThresholdMs ?? 300_000;
    const retryDelayMs = options.retryDelayMs ?? 10_000;

    this.tickOptions = { tickMs, silentThresholdMs, retryDelayMs };

    const tick = async () => {
      try {
        await this.tickRun();
      } catch (error) {
        this.deps.log?.(`supervisor tick error: ${errorMessage(error)}`);
      }
    };

    // Run immediately, then at the interval
    void tick();
    this.tickTimer = setInterval(tick, tickMs);
  }

  private async tickRun(): Promise<void> {
    const now = Date.now();
    // Get all agent sessions across all projects, then filter by status
    const allSessions = await this.deps.repo.list({ role: "agent" });

    for (const session of allSessions) {
      // Skip if the session is not in a running or starting state
      if (!["running", "starting"].includes(session.status)) continue;

      // Check the session progress - look at the latest progress
      const lastProgress = session.progress;
      const sessionCreatedAt = session.createdAt ? new Date(session.createdAt).getTime() : 0;
      const timeSinceStart = now - sessionCreatedAt;

      // If the session has been running for longer than the silent threshold
      // and has no recent progress, consider it silent
      const threshold = this.tickOptions.silentThresholdMs ?? 300_000;
      if (timeSinceStart > threshold && !lastProgress) {
        this.deps.log?.(
          `Supervisor: session ${session.id} is silent (${Math.round(timeSinceStart / 1000)}s), interrupting and retrying on another provider`,
        );

        // Interrupt the current turn
        try {
          await this.deps.sessions.interrupt(session.id);
        } catch (error) {
          this.deps.log?.(`Failed to interrupt turn: ${errorMessage(error)}`);
          continue;
        }

        // Wait before retrying
        await new Promise((resolve) => setTimeout(resolve, this.tickOptions.retryDelayMs ?? 10_000));

        // Try to start a new session on another provider
        // First, get the available providers
        const readyProviders = await this.deps.readyProviders?.() ?? [];
        if (readyProviders.length === 0) {
          this.deps.log?.("No ready providers for retry");
          continue;
        }

        // Get the current provider and model
        const currentProvider = session.provider;
        const currentModel = session.model;

        // Try each available provider, skipping the current one
        let retried = false;
        for (const providerId of readyProviders) {
          if (providerId === currentProvider) continue;

          try {
            // Start a new session on the alternative provider
            // Build the start request, only including defined model/effort
            const startWorkspace: import("@codeden/contracts").StartWorkspaceRequest = {
              mode: "worktree",
            };
            // Build the start request, only including defined model/effort
            const startRequest: import("@codeden/contracts").StartSessionRequest = {
              projectId: session.projectId,
              role: "agent",
              title: `Supervisor retry for ${session.id}`,
              provider: providerId,
              autonomy: session.autonomy,
              workKey: session.workKey,
              scope: session.scope,
              workspace: startWorkspace,
              // Optional fields that are safe to include for a retry session
              useSubscription: false,
              startedBy: { kind: "orchestrator", id: "supervisor-tick" },
            };
            if (currentModel !== undefined && currentModel !== null) {
              startRequest.model = currentModel;
            }
            if (session.effort !== undefined && session.effort !== null) {
              startRequest.effort = session.effort;
            }
            // Add optional fields that are safe to include for a retry session
            startRequest.prWatch = session.prWatch;
            startRequest.largeContext = session.largeContext;
            const newSessionResp = await this.deps.sessions.start(startRequest);

            // newSessionResp is a StartSessionResponse; when started, it has sessionId
            if (newSessionResp.status === "started" && newSessionResp.sessionId) {
              this.deps.log?.(
                `Supervisor: started new session ${newSessionResp.sessionId} on provider ${providerId}`,
              );
              retried = true;
              break; // Successfully started on another provider
            } else {
              this.deps.log?.(
                `Supervisor: failed to start session on ${providerId}: ${JSON.stringify(newSessionResp)}`,
              );
            }
          } catch (error) {
            this.deps.log?.(
              `Supervisor: failed to start session on ${providerId}: ${errorMessage(error)}`,
            );
          }
        }

        if (!retried) {
          this.deps.log?.("Supervisor: could not start session on any alternative provider");
        }
      }
    }
  }

  // Add tickOptions property declaration
  private tickOptions: SupervisorTickOptions = {};

  projectStatus(projectId: string): ProjectStatus {
    const project = this.deps.projects.get(projectId);
    const roleIds = this.roles.roleSessionIds();
    return buildProjectStatus({
      project,
      work: this.deps.repo
        .activeWork(projectId)
        .filter((w) => !(w.sessionId && roleIds.has(w.sessionId))),
      scheduled: this.automation.listScheduledRuns(projectId, 5),
      inbox: this.deps.inbox.list({ projectId }),
      outcomes: this.notices.recent(projectId, ["session.finished", "session.failed"], dayAgo()),
      factory: this.deps.factoryLoop?.(projectId) ?? null,
    });
  }

  overview(): Overview {
    const projects = this.deps.projects.list().map((p) => this.projectStatus(p.id));
    const pmMessages = this.notices
      .undelivered("orchestrator", null)
      .flatMap((n) =>
        n.type === "pm.message" && n.data.informational
          ? [{ projectId: n.projectId, text: n.data.text, at: n.createdAt }]
          : [],
      );
    return {
      generatedAt: new Date().toISOString(),
      projects,
      sharedWork: sharedWork(projects),
      pmMessages,
    };
  }

  /** The user's IANA timezone, for the clock times the PM and the orchestrator tell the user. */
  timezone(): string {
    const tz = this.deps.timezone?.();
    return tz && isValidTimezone(tz) ? tz : machineTimezone();
  }

  /** The project the person had in front of them when they last wrote to the orchestrator. */
  private shown: ShownInDen = { projectId: null, isNew: false };
  lookingAt(shown: ShownInDen): void {
    this.shown = shown;
  }

  /** The digest text for a role session's next turn. */
  digestFor(session: Session): string {
    if (session.role === "pm" && session.projectId) {
      return renderProjectDigest(
        this.projectStatus(session.projectId),
        Date.now(),
        this.timezone(),
      );
    }
    return renderOverviewDigest(
      { ...this.overview(), pmMessages: [] },
      Date.now(),
      this.timezone(),
      this.shown,
    );
  }

  // ---------------------------------------------------------------- messaging

  /**
   * Send a message to the orchestrator or a project's PM, creating the session if needed.
   * `from` labels the message in the queue tray when it has to wait for a running turn.
   */
  async sendToRole(
    role: OrchestrationRole,
    projectId: string | null,
    input: UserInput,
    whenBusy: "queue" | "steer" | "reject" = "queue",
    from: QueueSender = "user",
  ): Promise<RoleMessageResponse> {
    const session = await this.roles.ensure(role, projectId);
    const res = await this.deps.sessions.send(session.id, { input, whenBusy }, from);
    return { sessionId: session.id, status: res.status };
  }

  /**
   * `message_pm`: hand a PM a task without waiting. Past the loop guard's limit (§8.2) the
   * message is held and delivered automatically; the user's own requests are never held.
   */
  async messagePm(
    projectId: string,
    text: string,
    origin: MessageOrigin,
  ): Promise<RoleMessageResponse | HeldMessage> {
    await this.roles.ensure("pm", projectId);
    const forUser = this.loops.humanLed(origin);
    const askedFor = this.requests.passedOn(origin);
    if (!this.loops.mayDeliver(projectId, origin)) {
      return { status: "held", until: this.loops.hold(projectId, origin.sessionId, text) };
    }
    return this.sendToRole(
      "pm",
      projectId,
      relayed(messageFrom("orchestrator", text), forUser, askedFor),
      "queue",
      "orchestrator",
    );
  }

  /**
   * `ask_pm`: ask a PM and wait (up to `timeoutMs`) for the answer. A question the loop guard
   * holds back (§8.2) is answered later, as a message to the orchestrator.
   */
  async askPm(
    projectId: string,
    question: string,
    opts: { origin: MessageOrigin; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<(AskOutcome & { pmSessionId: string }) | HeldMessage> {
    const pm = await this.roles.ensure("pm", projectId);
    const forUser = this.loops.humanLed(opts.origin);
    const askedFor = this.requests.passedOn(opts.origin);
    const askId = randomUUID().slice(0, 8);
    const target = { pmSessionId: pm.id, projectId, fromSessionId: opts.origin.sessionId };
    const text = [
      `Question from the orchestrator ${askMarker(askId)}:`,
      question,
      "",
      "Answer in your final message of this turn: it is returned to the orchestrator directly.",
    ].join("\n");
    if (!this.loops.mayDeliver(projectId, opts.origin)) {
      this.asks.register(askId, target, { detached: true });
      return { status: "held", until: this.loops.hold(projectId, opts.origin.sessionId, text) };
    }
    this.asks.register(askId, target);
    const answer = this.asks.wait(
      askId,
      opts.timeoutMs ?? this.deps.options?.askTimeoutMs ?? 180_000,
      opts.signal,
    );
    await this.deps.sessions.send(
      pm.id,
      {
        input: relayed({ text, attachments: [], from: "orchestrator" }, forUser, askedFor),
        whenBusy: "queue",
      },
      "orchestrator",
    );
    return { ...(await answer), pmSessionId: pm.id };
  }

  /** `message_orchestrator`: a PM reports; informational messages never wake the orchestrator. */
  messageOrchestrator(
    pm: Session,
    text: string,
    opts: { informational: boolean; replyTo?: string },
  ): "answered" | "queued" | "noted" {
    if (opts.replyTo && this.asks.answer(opts.replyTo, text)) return "answered";
    this.postToOrchestrator(pm.projectId, pm.id, text, opts.informational);
    return opts.informational ? "noted" : "queued";
  }

  /** Record a notice (other services: GitHub checks, automations); wakes its target when asked. */
  notify(draft: NoticeDraft, wake = true): Notice | undefined {
    const created = this.notices.create({ ...draft, wake });
    if (created && wake) this.wakes.request(wakeKey(created.target, created.projectId));
    return created;
  }

  /** Whether a project's undelivered notice with this id prefix exists (a sender's dedupe key). */
  hasUndeliveredNotice(projectId: string, idPrefix: string): boolean {
    return this.notices.byIdPrefix(projectId, idPrefix).some((n) => n.deliveredAt === null);
  }

  /** A project's notices with this id prefix, oldest first (a dedupe key family's history). */
  noticesWithIdPrefix(projectId: string, idPrefix: string): Notice[] {
    return this.notices.byIdPrefix(projectId, idPrefix);
  }

  // ---------------------------------------------------------------- internals

  private postToOrchestrator(
    projectId: string | null,
    fromSessionId: string,
    text: string,
    informational: boolean,
    id = `pm.message:${randomUUID()}`,
  ): void {
    const name = projectId ? this.projectName(projectId) : "a project";
    this.notify(
      {
        id,
        type: "pm.message",
        projectId,
        target: "orchestrator",
        sessionId: fromSessionId,
        title: `${informational ? "Update" : "Message"} from the PM of ${name}`,
        data: { fromSessionId, text, informational },
      },
      !informational,
    );
  }

  private onConflict(record: ConflictRecord): void {
    if (!record.projectId) return;
    this.notify({
      id: `conflict:${record.id}`,
      type: "conflict",
      projectId: record.projectId,
      target: "pm",
      sessionId: record.existing[0]?.sessionId ?? null,
      title: `Conflict: ${record.request.purpose}`,
      data: {
        conflictId: record.id,
        workKey: record.request.workKey,
        purpose: record.request.purpose,
        requestedBy: record.request.startedBy,
        existing: record.existing,
      },
    });
  }

  private onEvents(events: RawEventEnvelope[]): void {
    this.asks.onEvents(events);
    const relevant = events.some(
      (e) =>
        e.type === "agent.turn.completed" ||
        e.type === "agent.turn.failed" ||
        e.type === "agent.turn.started" ||
        e.type === "inbox.created" ||
        // A session's repeat failure updates its open item (InboxService appends it alone).
        (e.type === "inbox.updated" && isRepeatFailure((e.payload as { item: InboxItem }).item)) ||
        e.type === "session.updated" ||
        e.type === "automation_run.updated" ||
        GITHUB_NOTICE_EVENTS.has(e.type),
    );
    if (!relevant) return;
    setImmediate(() => {
      try {
        this.cards.attach(events);
        this.delivery.onEvents(events);
        this.limits.onEvents(events);
        const session = (id: string) => this.deps.repo.find(id)?.session;
        const derived = [
          ...deriveNotices(events, {
            session,
            finalMessage: (sessionId, turnId) =>
              finalAssistantMessage(this.deps.db, sessionId, turnId),
            turnKind: (sessionId, turnId) => this.deps.repo.turn(sessionId, turnId)?.kind,
            mcpServer: (sessionId, itemId) => formServerOf(this.deps.repo, sessionId, itemId),
          }),
          ...deriveGithubNotices(events, session, this.deps.trustedAuthors),
        ];
        for (const { notice, wake } of derived) this.notify(notice, wake);
      } catch (error) {
        this.deps.log?.(`orchestration notices: ${errorMessage(error)}`);
      }
    });
  }

  /** Deliver pending notices to their target with one wake (called by the scheduler). */
  private async fire(key: string): Promise<WakeResult> {
    const role: OrchestrationRole = key === "orchestrator" ? "orchestrator" : "pm";
    const projectId = role === "pm" ? key.slice(3) : null;
    if (this.notices.undelivered(role, projectId).length === 0) return "empty";
    // An archived project's sessions take no input (§13): its PM isn't woken, or started.
    if (inArchivedProject(this.deps.projects, { projectId })) return "empty";
    const session = await this.roles.ensure(role, projectId);
    if (isActiveSession(session)) return "busy";
    await this.deps.sessions.send(
      session.id,
      { input: { text: WAKE_TEXT, attachments: [] }, whenBusy: "reject" },
      "codeden",
    );
    return "sent";
  }

  private projectName(id: string): string {
    try {
      return this.deps.projects.get(id).name;
    } catch {
      return id;
    }
  }
}

/**
 * An orchestrator message to a PM, marked when it passes on the user's own request (a turn the
 * user started), so the PM's turn carries the user's authority (`LoopGuard.turnStarted`), and
 * with which of the user's messages that was, when it is known (`UserRequests`).
 */
function relayed(input: UserInput, forUser: boolean, askedFor: UserRequestRef | null): UserInput {
  if (!forUser) return input;
  return { ...input, relayedForUser: true, ...(askedFor ? { askedFor } : {}) };
}

/** Scheduler key of a notice target. */
export function wakeKey(target: "pm" | "orchestrator", projectId: string | null): string {
  return target === "orchestrator" ? "orchestrator" : `pm:${projectId ?? ""}`;
}
