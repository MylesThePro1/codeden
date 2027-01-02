import { existsSync, mkdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import {
  adaptiveStartBudgetMs,
  ignoringTurnedOff,
  type McpServerConfig,
  type Project,
  projectBlocksTraining,
  remainingStartBudgetMs,
  type Session,
  SessionOptions,
  StartLatencyWindow,
  startTimeoutDetail,
  type TokenSaverSettings,
  tokenSaverLevel,
  type UserInput,
  type WorkspaceRequest,
  worktreeLinkMessage,
} from "@codeden/contracts";
import { remoteEnv } from "../../execution/limits";
import type { SandboxService } from "../../execution/sandboxes";
import { codedenSystemPrompt, MCP_SERVER_NAME } from "../../mcp/prompt";
import type { McpTokenStore } from "../../mcp/tokens";
import { linkedComponent } from "../../paths";
import { projectSkillsNote } from "../agent-config/project-skills";
import { workflowSkillsNote } from "../agent-config/workflow-skills";
import type { ArtifactService } from "../artifacts";
import type { DecisionsService } from "../decisions";
import { errorMessage, RunnerLoginRequired, ServiceError } from "../errors";
import type { GitBroker } from "../git-broker";
import type { InboxService } from "../inbox-service";
import type { ProjectGroupsService } from "../orchestration/project-groups";
import { readProjectConfig, unreadableToolRules } from "../projects/project-config";
import type { ProjectService } from "../projects/project-service";
import { findModel, freeSessionTarget, resolveModel } from "../providers/model-choice";
import { modelTrainingOf } from "../providers/model-data-policy";
import {
  clonesWorkspaces,
  isRemoteRunner,
  type RunnerDeps,
  type RunnerPort,
  runnerErrorCode,
  runnerForSession,
  runnerUnavailable,
} from "../runner-port";
import { agentSlotReason } from "./agent-slots";
import { buildCacheEnv } from "./build-cache";
import { type PreparedWorkspace, prepareCloneWorkspace } from "./clone-workspace";
import { slugWords } from "./conflicts";
import type { ForkStart } from "./fork";
import { withHandoffBrief } from "./handoff";
import { ownBranch } from "./own-branch";
import { allowedLevel } from "./permissions";
import type { SessionRepo } from "./repo";
import { buildRepoMap, repoMapNote } from "./repo-map";
import { withSetupNote } from "./setup-failure";
import { seenSetups, settleSetup } from "./setup-gate";
import { StartAttempt, StartCancelledError, within } from "./start-attempt";
import { StartSlots } from "./start-slots";
import { StoppedMeanwhile } from "./stops";
import { tokenSaverNote } from "./token-saver";
import { setUnanswered, unansweredCode } from "./unanswered-start";

export interface LauncherDeps extends RunnerDeps {
  repo: SessionRepo;
  projects: ProjectService;
  /**
   * The project groups (#199), for the memory prompt and the skills a member agent session
   * gets. A function because the orchestration service that owns them is built after this
   * launcher. Absent: no group features.
   */
  groups?: () => Pick<ProjectGroupsService, "sharedSkillsFor" | "promptMemoryGroup">;
  inbox: InboxService;
  /**
   * CodeDen's data directory (§6), sent with every session so the agent's policy guards the
   * credential files in it (`SessionOptions.codedenHome`, §15).
   */
  home: string;
  /**
   * Where each session's artifacts live: its folder is sent with it, so the agent may read its
   * own screenshots without asking (`SessionOptions.artifactsDir`, §11.2).
   */
  artifacts?: Pick<ArtifactService, "sessionDir">;
  /**
   * Where new worktrees go (`<home>/wt` by default, #172): `wt/<project>/<session>`
   * under the resolved folder. A function reads the live setting, so a change
   * applies to the next allocation without a restart.
   */
  worktreesDir: string | (() => string);
  /** Every managed workspaces root (#172), sent with local sessions' options. */
  worktreeRoots?: () => readonly string[];
  /** `<home>/orchestrator`: the orchestrator's working directory (§8.1). */
  orchestratorDir: string;
  /** Issues the per-session MCP token handed to the agent (§8.3). */
  tokens: McpTokenStore;
  log?: (message: string) => void;
  /** How long to wait for the runner before failing a start. */
  connectTimeoutMs?: number;
  /** Clone URLs and brokered credentials for runners that don't share this disk (§9). */
  git?: GitBroker;
  /** Sandboxes for projects whose sessions run in containers (`docs/remote-runners.md` §8). */
  beforeAllocate?: () => Promise<void>;
  allocated?: (path: string) => void;
  sandboxes?: Pick<SandboxService, "wants" | "place" | "release" | "target"> &
    Partial<Pick<SandboxService, "deviceCredentials" | "power" | "recordFor">>;
  /** The programs a session's provider starts as MCP servers (`SessionOptions.toolServers`). */
  toolServers?: (session: Session) => SessionOptions["toolServers"];
  /** The token saver settings (`Settings.tokenSaver`, #602); absent means off. */
  tokenSaver?: () => TokenSaverSettings;
  /**
   * Whether agent CLIs may use a repository's own agent config
   * (`Settings.providers.repositoryAgentConfig`); absent means no.
   */
  repositoryAgentConfig?: () => boolean;
  /** The paid models the owner approved (`Settings.providers.approvedPaidModels`). */
  approvedPaidModels?: () => readonly string[];
  /** The user's home folder, when the bundled workflow skills are on; absent or null: off. */
  workflowSkillsHome?: () => string | null;
  /**
   * A project's durable memory note (#84), read at session start so a new session recalls what
   * earlier sessions in the same project approved; null (or absent) starts it as before.
   */
  projectMemory?: (projectId: string) => string | null;
  /**
   * Idle suspension (#99, `Settings.sessions.providerIdle*`): minutes a session's process is
   * kept idle, and the roles never suspended. Absent: the runner's own defaults stand.
   */
  idleSuspend?: () => { minutes: number; exemptRoles: readonly string[] };
  /**
   * The env vars of a registered ACP agent (Settings → Providers), by provider id: their
   * names are in settings, their values in the OS keychain. Returned for the agent process
   * only, never written down. Absent: no ACP agents.
   */
  acpEnv?: (providerId: string) => Promise<Record<string, string> | undefined>;
  /**
   * How many sessions may open at once per runner (#5). Shared with the utility jobs, which
   * yield while the machine is busy.
   */
  startSlots?: StartSlots;
  /**
   * The machine-wide limit on agent sessions working at once (#603). A start beyond it waits
   * in the queue; the orchestrator and project managers are exempt. Absent: no limit there.
   */
  limit?: () => number;
  /**
   * Pins the `session.start` budget (#114): tests set it so a timeout is quick. Without
   * it the budget is adaptive - floor {@link START_BUDGET_FLOOR_MS}, cap
   * {@link START_BUDGET_CAP_MS}, grown by measured start latency, starts active/waiting
   * on the runner and core count, measured from when the start's slot was taken.
   */
  startTimeoutMs?: number;
  /** Pins a start's wait for a free slot (#5); without it the wait is adaptive, capped. */
  startQueueTimeoutMs?: number;
  /** Pins the hard deadline of one start attempt (#5); without it {@link START_HARD_CAP_MS}. */
  startHardTimeoutMs?: number;
  /** Owner decisions (#216) injected into every session's system prompt. */
  decisions?: Pick<DecisionsService, "activeForSession">;
}

/**
 * A fork's start (§9): its worktree branches from the source's branch (`WorkspaceRequest.baseRef`),
 * then gets the source's latest checkpoint as uncommitted changes; its pull request still
 * targets the source's base branch.
 */
export interface LaunchFork {
  /** The branch the fork's pull request targets (the source's base branch). */
  baseBranch: string | null;
  /** The source's latest checkpoint; omitted when it has none yet. */
  restoreCheckpoint?: { sessionId: string; index: number };
}

/** What a start needs: the first input, the workspace to prepare and, for a fork, its plan. */
export interface LaunchOptions {
  input?: UserInput;
  workspace: WorkspaceRequest;
  fork?: LaunchFork;
  /** Starts tried before this one (a queued retry), for its backoff while the runner is away. */
  attempts?: number;
  /** Whether it was told to stop since: then no agent is started (`SessionStops.watch`). */
  isStopped?: () => boolean;
}

const PREPARE_TIMEOUT_MS = 10 * 60_000;
/**
 * The `session.start` budget floor and cap (#114): the budget is adaptive between them
 * (measured start latency, slots active/waiting on the runner, cores) and its clock starts
 * when the start's slot is taken — queue time behind other boots never charges against it.
 * The floor outlasts the runner's own open budget, so the runner's step/elapsed verdict
 * normally lands first; a merely slow start is never reported as a failed run (#5).
 */
export const START_BUDGET_FLOOR_MS = 5 * 60_000;
export const START_BUDGET_CAP_MS = 15 * 60_000;

/**
 * How long a start may wait for a free slot before it gives up (#5): never eternal behind
 * boots that hang. The floor covers a few slow boots ahead; each round of the line adds one,
 * up to the cap. A start next in line is never failed for the wait itself.
 */
export const START_QUEUE_FLOOR_MS = 5 * 60_000;
export const START_QUEUE_CAP_MS = 15 * 60_000;

/**
 * The hard wall of one start attempt (#5): whatever step it is on, a start ends by this.
 * It is the backstop above the step budgets (queue + prepare + open), never the first timer.
 */
export const START_HARD_CAP_MS = 30 * 60_000;

/** Before the slot: credentials, a Box placement. Bounded, but not the start's own budget. */
const SIDE_STEP_MS = 2 * 60_000;

/** A wait for a free model: the first retry, doubling per attempt up to the cap. */
export const FREE_MODEL_RETRY_FLOOR_MS = 10_000;
export const FREE_MODEL_RETRY_CAP_MS = 60_000;

/** A start whose session was stopped (or archived) while it waited or prepared: not a failure. */
class StartCancelled extends Error {
  readonly code = "start_cancelled";
  constructor(sessionId: string) {
    super(`Start of ${sessionId} cancelled: the session was stopped`);
    this.name = "StartCancelled";
  }
}
/**
 * `session.start` refusals after which no provider process of the session runs on the runner:
 * it was neither hosted nor being opened (those answer `session_exists`), and this open failed.
 */
const NOTHING_RUNS = new Set(["open_failed", "unknown_provider"]);

/** `pre_tool` hooks come from the project's own folder, never a worktree (like `post_tool`). */
function preToolHooksOf(session: Session, project: Project | null) {
  if (session.role !== "agent" || !project) return {};
  const problems = unreadableToolRules(project.path);
  if (problems) {
    throw new ServiceError(
      400,
      "tool_rules_unreadable",
      `This project's tool rules can't be read, so the session was not started without them. Fix .codeden/project.json in ${project.path}, then try again: ${problems.join("; ")}`,
    );
  }
  const hooks = readProjectConfig(project.path)?.hooks.filter((h) => h.event === "pre_tool");
  return hooks?.length ? { preToolHooks: hooks } : {};
}

/**
 * Starts sessions on their runner (the one in `sessions.runnerId`, else the home runner):
 * prepares the workspace (`workspace.prepare`), then opens the provider session
 * (`session.start`). Failures mark the session failed and raise a `run_failed` inbox item
 * instead of throwing, since starts run in the background.
 */
export class SessionLauncher {
  private readonly slots: StartSlots;
  /** Measured `session.start` durations: the latency signal for the next start's budget. */
  private readonly startLatencies = new StartLatencyWindow();
  /**
   * The starts in flight, one per session (#5): a second launch of the same session joins
   * nothing and starts nothing, so one session can never open twice.
   */
  private readonly starts = new Map<string, StartAttempt>();

  constructor(private readonly deps: LauncherDeps) {
    this.slots = deps.startSlots ?? new StartSlots();
  }

  /**
   * Start a new session in the background: failures mark it failed (see `start`). A start the
   * runner didn't answer is recorded as such (`unanswered-start.ts`): the session may still open.
   */
  async launch(sessionId: string, opts: LaunchOptions): Promise<void> {
    const waiting = this.slotWait(sessionId);
    if (waiting !== null) {
      this.queueForSlot(sessionId, opts, waiting);
      return;
    }
    try {
      await this.start(sessionId, opts);
    } catch (error) {
      // Stopped while it waited or prepared (here or on the runner): the stop already
      // said so; no failure, no inbox item, and nothing was opened (#114).
      if (
        error instanceof StartCancelled ||
        error instanceof StartCancelledError ||
        runnerErrorCode(error) === "cancelled"
      ) {
        this.deps.log?.(`session ${sessionId}: start cancelled`);
        return;
      }
      // A runner that is draining (an upgrade or shutdown is finishing its turns) or not
      // connected yet takes no new work. The start waits in the queue for it, with backoff,
      // instead of failing: the runner comes back and the session starts then (#27).
      const runnerCode =
        runnerErrorCode(error) ?? (error instanceof ServiceError ? error.code : undefined);
      // No free model to open on: wait in the queue with backoff (never fail, never run paid).
      if (!opts.fork && runnerCode === "no_free_model") {
        this.waitForFreeModel(sessionId, opts);
        return;
      }
      if (!opts.fork && (runnerCode === "draining" || runnerCode === "runner_unavailable")) {
        this.waitForRunner(sessionId, opts, runnerCode);
        return;
      }
      // Whoever stopped it knows, and nothing went wrong.
      if (error instanceof StoppedMeanwhile || runnerErrorCode(error) === "stopped") return;
      if (
        !opts.fork &&
        error instanceof ServiceError &&
        ["runner_limit", "workspace_limit", "backend_unavailable", "runner_login"].includes(
          error.code,
        ) &&
        error.status === 503
      ) {
        const repo = this.deps.repo;
        const current = repo.get(sessionId);
        if (current.status !== "starting") return;
        let expired = false;
        if (error instanceof RunnerLoginRequired && current.runnerId) {
          const since = current.workspace?.loginSince;
          if (since && Date.now() - Date.parse(since) > 15 * 60000) {
            const power = this.deps.sandboxes?.power?.(current, false);
            const paused = power
              ? await within(
                  power.then(
                    () => true,
                    () => false,
                  ),
                  SIDE_STEP_MS,
                  false,
                )
              : false;
            expired = paused;
          }
        }
        repo.setStartMeta(sessionId, (m) => ({
          ...defaultMeta(opts.workspace),
          ...m,
          pending: { workspace: opts.workspace, input: opts.input },
        }));
        repo.update(sessionId, (s) => ({
          ...s,
          status: "queued",
          workspace: {
            ...s.workspace,
            ...(expired ? { paused: true } : {}),
            loginSince:
              !expired && error instanceof RunnerLoginRequired
                ? (s.workspace?.loginSince ?? new Date().toISOString())
                : undefined,
            waiting: {
              reason: expired
                ? "Sign-in paused. Resume this Box to continue with the original request."
                : error.message,
              retryAt: new Date(
                Date.now() + (error instanceof RunnerLoginRequired ? 15000 : 60000),
              ).toISOString(),
              ...(error instanceof RunnerLoginRequired ? { login: error.login } : {}),
            },
          },
        }));
        return;
      }
      const code = unansweredCode(error);
      if (code) setUnanswered(this.deps.repo, sessionId, { code, at: new Date().toISOString() });
      this.fail(sessionId, "start", error);
    }
  }

  /**
   * The runner can't take the start now (it is draining for a restart, or not connected): keep
   * the start in the queue and try again with exponential backoff (2 s to 30 s). The session
   * says why it waits, and the queue starts it once the runner is ready (#27). It is the same
   * session, so a retry never makes a second one.
   */
  private waitForRunner(sessionId: string, opts: LaunchOptions, code: string): void {
    const { repo } = this.deps;
    const current = repo.find(sessionId);
    if (current?.session.status !== "starting") return;
    const attempts = opts.attempts ?? current.startMeta?.pending?.attempts ?? 0;
    const delayMs = Math.min(2000 * 2 ** attempts, 30_000);
    const reason =
      code === "draining"
        ? "The runner is restarting. This session starts automatically when it is ready."
        : "Waiting for the runner to connect. This session starts automatically when it is ready.";
    repo.setStartMeta(sessionId, (m) => ({
      ...defaultMeta(opts.workspace),
      ...m,
      pending: { workspace: opts.workspace, input: opts.input, attempts: attempts + 1 },
    }));
    repo.update(sessionId, (s) => ({
      ...s,
      status: "queued",
      workspace: {
        ...s.workspace,
        waiting: { reason, retryAt: new Date(Date.now() + delayMs).toISOString() },
      },
    }));
    this.deps.log?.(`session ${sessionId}: runner ${code}; retrying in ${delayMs} ms`);
  }

  /**
   * No free model can run this start now: keep it in the queue and retry with bounded backoff
   * (10 s doubling to 60 s) as the provider catalog is re-read. The session keeps its work and
   * is never marked failed for this, and it never falls back to a paid model or another
   * provider.
   */
  private waitForFreeModel(sessionId: string, opts: LaunchOptions): void {
    const { repo } = this.deps;
    const current = repo.find(sessionId);
    if (current?.session.status !== "starting") return;
    const attempts = opts.attempts ?? current.startMeta?.pending?.attempts ?? 0;
    const delayMs = Math.min(FREE_MODEL_RETRY_FLOOR_MS * 2 ** attempts, FREE_MODEL_RETRY_CAP_MS);
    const reason =
      "No free model is available right now. Agents may only use free models from OpenCode, OpenCode Go and the providers set up in Pi; this session starts automatically when one is listed.";
    repo.setStartMeta(sessionId, (m) => ({
      ...defaultMeta(opts.workspace),
      ...m,
      pending: { workspace: opts.workspace, input: opts.input, attempts: attempts + 1 },
    }));
    repo.update(sessionId, (s) => ({
      ...s,
      status: "queued",
      workspace: {
        ...s.workspace,
        waiting: { reason, retryAt: new Date(Date.now() + delayMs).toISOString() },
      },
    }));
    this.deps.log?.(`session ${sessionId}: no free model; retrying in ${delayMs} ms`);
  }

  /**
   * The machine-wide agent limit when this session has to wait for a slot (#603), null when it
   * may start now. The session's own place is left out of the count, so one that was just
   * admitted by the queue passes; a role session or an unknown one never waits.
   */
  private slotWait(sessionId: string): number | null {
    const limit = this.deps.limit?.() ?? 0;
    if (limit <= 0) return null;
    const session = this.deps.repo.find(sessionId)?.session;
    if (session?.role !== "agent") return null;
    return this.deps.repo.activeAgents(sessionId) >= limit ? limit : null;
  }

  /**
   * Keep a start in the queue until a slot of the machine-wide agent limit frees (#603). The
   * queue starts it, oldest first; the end of a slot-holding session wakes the queue. A fork,
   * handoff or review keeps its plan in `forkStart`, which the queue starts it from.
   */
  private queueForSlot(sessionId: string, opts: LaunchOptions, limit: number): void {
    const { repo } = this.deps;
    // Stopped meanwhile (or moved on): never bring it back as queued, as a runner wait doesn't.
    if (repo.find(sessionId)?.session.status !== "starting") return;
    if (!opts.fork) {
      repo.setStartMeta(sessionId, (m) => ({
        ...defaultMeta(opts.workspace),
        ...m,
        pending: {
          workspace: opts.workspace,
          ...(opts.input ? { input: opts.input } : {}),
          ...(opts.attempts ? { attempts: opts.attempts } : {}),
        },
      }));
    }
    repo.update(sessionId, (s) => ({
      ...s,
      status: "queued",
      workspace: {
        ...s.workspace,
        waiting: {
          reason: agentSlotReason(limit),
          retryAt: new Date(Date.now() + 30_000).toISOString(),
        },
      },
    }));
  }

  /**
   * Start a session: in a project whose sessions run in containers, it gets its own first
   * (`docs/remote-runners.md` §8). A start that fails after that removes the container again
   * and forgets it, so the next message starts over in a new one rather than anywhere else.
   *
   * The whole attempt is supervised (#5): one start per session, every await under a step
   * budget and a hard deadline, and its progress marker shown on the session. A start that
   * runs out of time is cancelled on the runner and its slot released; it can never stay
   * "starting" with no timer.
   */
  private async start(sessionId: string, opts: LaunchOptions): Promise<void> {
    const attempt = this.beginAttempt(sessionId);
    // Already starting: the first attempt owns this session; a second one would open it twice.
    if (!attempt) return;
    try {
      this.keepWorkspaceStart(sessionId, opts);
      // Stopped or archived before this attempt began: open nothing (no Box either).
      this.throwIfStopped(sessionId);
      const session = this.deps.repo.get(sessionId);
      const project = session.projectId ? this.deps.projects.get(session.projectId) : null;
      const sandboxes = this.deps.sandboxes;
      if (!sandboxes?.wants(session, project, { fork: opts.fork !== undefined })) {
        return await this.startOn(session, project, opts, attempt);
      }
      // Creating a role conversation is a read path. Provision on its first message.
      if (!opts.input && session.role !== "agent") {
        this.deps.repo.update(sessionId, (s) => ({
          ...s,
          status: "idle",
          workspace: { ...s.workspace, backend: sandboxes.target(project), dormant: true },
        }));
        return;
      }
      const home = this.deps.runner.providers().find((p) => p.id === session.provider);
      attempt.begin("workspace", "provisioning the box", SIDE_STEP_MS);
      const runnerId = await attempt.run(sandboxes.place(session, project, home));
      this.deps.repo.update(sessionId, (s) => ({ ...s, runnerId }));
      const backend = runnerForSession(this.deps, sessionId).remote?.().backend;
      this.deps.repo.workspaceUpdate([sessionId], (s) => ({
        ...s,
        workspace: { ...s.workspace, backend, paused: false, dormant: false },
      }));
      try {
        await this.startOn(this.deps.repo.get(sessionId), project, opts, attempt);
      } catch (error) {
        if (error instanceof ServiceError && error.code === "runner_login") throw error;
        // A lost acknowledgement after preparation may hide a running turn. Never tear down that disk.
        if (
          !this.deps.repo.find(sessionId)?.startMeta?.workspaceStart ||
          sandboxes.recordFor?.(this.deps.repo.get(sessionId))?.pool
        )
          throw error;
        attempt.begin("workspace", "removing the box", SIDE_STEP_MS);
        const released = await attempt
          .run(sandboxes.release(this.deps.repo.get(sessionId), { force: true }))
          .catch(() => null);
        if (released?.status !== "removed") throw error;
        this.deps.repo.update(sessionId, (s) => ({ ...s, runnerId: null, workspace: undefined }));
        throw error;
      }
    } finally {
      this.endAttempt(sessionId, attempt);
    }
  }

  /**
   * Prepare the session's workspace on its runner, record it on the session, then open the
   * provider session. Throws on failure; nothing reaches the provider when the workspace could
   * not be prepared. Every await is under the attempt's step budget (#5).
   */
  private async startOn(
    session: Session,
    project: Project | null,
    opts: LaunchOptions,
    attempt: StartAttempt,
  ) {
    const { repo } = this.deps;
    const sessionId = session.id;
    const runner = runnerForSession(this.deps, sessionId);
    attempt.begin("waiting", "connecting to the runner", 30_000);
    await attempt.run(this.requireRunner(runner));
    const release = await this.takeStartSlot(runner, attempt, session.role);
    // The start's budget clock begins here, at its slot: queue time is not charged (§114).
    const bootBegan = Date.now();
    try {
      // Stopped while it waited for a slot: no workspace work for a session nobody will open.
      this.throwIfStopped(sessionId);
      attempt.begin("workspace", "reading credentials", SIDE_STEP_MS);
      const runnerEnv = await attempt.run(this.credentials(runner, session));
      if (session.workspace?.loginSince)
        repo.workspaceUpdate([session.id], (s) => ({
          ...s,
          workspace: { ...s.workspace, loginSince: undefined },
        }));
      attempt.begin("workspace", "creating the worktree", PREPARE_TIMEOUT_MS);
      const ws = await attempt.run(
        this.prepareWorkspace(runner, session, project, opts.workspace, opts.fork),
      );
      if (ws.worktreePath) this.deps.allocated?.(ws.worktreePath);
      // A prepared folder another session already owns (asked for as `existing`, or reused
      // because that session's worktree holds the branch): attach to its workspace. A
      // workspace the runner just created is this session's own, even if its path is shared
      // by a runner that hands out one folder for everything.
      const ownerFound =
        clonesWorkspaces(runner) || ws.created
          ? undefined
          : repo.inFolder(ws.cwd).find((s) => s.worktreePath && !s.worktreeRemovedAt);
      const owner = ownerFound?.id === sessionId ? undefined : ownerFound;
      // A delegate child sharing its parent's folder (`delegate_task` with no worktree of its
      // own, #88) is meant to run alongside the parent's turn, so the parent working is no
      // refusal; a checkout actually being released still is.
      const delegateOfOwner =
        session.parentSessionId === owner?.id && session.startedBy.kind === "agent";
      if (owner) {
        if (repo.moving(owner.id) || owner.workspace?.releasing)
          throw new ServiceError(409, "workspace_busy", "The checkout is being released");
        if (!delegateOfOwner && ["running", "waiting", "starting"].includes(owner.status))
          throw new ServiceError(
            409,
            "workspace_busy",
            `The worktree at ${ws.cwd} is in use by "${owner.title ?? owner.purpose}" (session ${owner.id}). Wait for it to finish, or release it by archiving that session.`,
          );
      }
      repo.update(sessionId, (s) => ({
        ...s,
        cwd: ws.cwd,
        worktreePath: ws.worktreePath,
        workspace: ws.worktreePath
          ? {
              ...s.workspace,
              backend: "local",
              ...(owner ? { owner: owner.id } : {}),
              generated:
                !!ws.newBranch &&
                (!opts.workspace.branch || opts.workspace.branch.startsWith("codeden/review-")) &&
                !!ws.branch?.startsWith("codeden/"),
            }
          : owner
            ? { ...s.workspace, owner: owner.id, backend: "local" }
            : s.workspace,
        branch: ws.branch,
        baseBranch: ws.baseBranch,
      }));
      // Prepared: later starts open the session where it now is.
      repo.setStartMeta(sessionId, (m) => ({
        ...defaultMeta(opts.workspace),
        ...m,
        workspaceStart: null,
        ...(ws.fallback ? { workspaceFallback: ws.fallback } : {}),
      }));
      const brief = this.pendingBrief(sessionId);
      const input = brief ? withHandoffBrief(brief, opts.input) : opts.input;
      // Stopped while it queued or prepared: never send the start (#114).
      this.throwIfStopped(sessionId, opts.isStopped);
      this.setStartRetry(sessionId, input, opts.workspace);
      const result = await this.open(
        runner,
        {
          ...session,
          cwd: ws.cwd,
          worktreePath: ws.worktreePath,
          branch: ws.branch,
          baseBranch: ws.baseBranch,
        },
        withSetupNote(input, ws.setupNote),
        runnerEnv,
        bootBegan,
        attempt,
      );
      // A start that timed out or was stopped while the open answered late changes nothing:
      // its attempt no longer owns the session (#5).
      this.throwIfStopped(sessionId, opts.isStopped);
      if (attempt.aborted) throw new StartCancelledError("superseded");
      if (brief) this.briefDelivered(sessionId);
      repo.update(sessionId, (s) => ({
        ...s,
        resumeToken: s.resumeToken ?? result.resumeToken,
        runnerId: runner.runnerId() ?? s.runnerId,
        status: s.status === "starting" ? (input ? "running" : "idle") : s.status,
      }));
      this.clearStartRetry(sessionId);
    } finally {
      release();
    }
  }

  /**
   * A session stopped (or archived) while its start queued for a slot or prepared its
   * workspace must never open (#114): checked at the last moment before `session.start`
   * is sent. The runner cancels the same race one step later, while the open is in flight.
   */
  private throwIfStopped(sessionId: string, isStopped?: () => boolean): void {
    if (isStopped?.()) throw new StoppedMeanwhile();
    const current = this.deps.repo.find(sessionId)?.session;
    if (current && (current.status === "stopped" || current.archivedAt))
      throw new StartCancelled(sessionId);
  }

  /**
   * Take one of the runner's start slots (#5; agents only), showing "waiting for a start slot" while
   * others are open. The release is idempotent. The wait is bounded and cancellable: a
   * stopped session or an expired start leaves the line instead of taking a slot later.
   */
  private async takeStartSlot(
    runner: RunnerPort,
    attempt: StartAttempt,
    role: Session["role"],
  ): Promise<() => void> {
    // The orchestrator and PMs only direct work: they never wait behind agent starts.
    if (role !== "agent") return () => {};
    const budget = this.queueBudget();
    attempt.begin("waiting", undefined, budget);
    return attempt.run(
      this.slots.acquire(slotKey(runner), {
        signal: attempt.signal,
        onWait: (ahead) =>
          attempt.begin(
            "waiting",
            ahead > 0 ? `${ahead} start${ahead === 1 ? "" : "s"} ahead` : undefined,
            this.queueBudget(ahead),
          ),
      }),
    );
  }

  /** A start's wait for a slot: pinned, or the floor plus one boot per round of the line. */
  private queueBudget(ahead = 0): number {
    if (this.deps.startQueueTimeoutMs !== undefined) return this.deps.startQueueTimeoutMs;
    const rounds = Math.floor(ahead / Math.max(1, this.slots.limit));
    return Math.min(START_QUEUE_CAP_MS, START_QUEUE_FLOOR_MS + rounds * START_BUDGET_FLOOR_MS);
  }

  /**
   * Supervise one start of this session (#5), or null when one is already in flight: a
   * second one would open the same session twice.
   */
  private beginAttempt(sessionId: string): StartAttempt | null {
    if (this.starts.has(sessionId)) return null;
    const attempt = new StartAttempt({
      repo: this.deps.repo,
      sessionId,
      hardMs: this.deps.startHardTimeoutMs ?? START_HARD_CAP_MS,
      ...(this.deps.log ? { log: this.deps.log } : {}),
      onDeadline: () => this.stopOnDeadline(sessionId),
    });
    this.starts.set(sessionId, attempt);
    return attempt;
  }

  private endAttempt(sessionId: string, attempt: StartAttempt): void {
    attempt.end();
    if (this.starts.get(sessionId) === attempt) this.starts.delete(sessionId);
  }

  /**
   * End this session's start, if one is in flight (#5): its waits abort now, and nothing it
   * was doing opens later. Returns whether there was one. `stopped` is a person's stop (the
   * caller stops the runner's process); `superseded` is a start replaced by newer state.
   */
  cancel(sessionId: string, reason: "stopped" | "superseded" = "stopped"): boolean {
    const attempt = this.starts.get(sessionId);
    if (!attempt) return false;
    attempt.cancel(reason);
    return true;
  }

  /** A start ran out of time: cancel what may still be opening on the runner (#5). */
  private stopOnDeadline(sessionId: string): void {
    const runner = runnerForSession(this.deps, sessionId);
    void runner.request({ name: "session.stop", sessionId }, 5_000).catch(() => undefined);
  }

  /** The open answered after its deadline: stop the session it opened, never a zombie start. */
  private stopLateOpen(runner: RunnerPort, sessionId: string): void {
    void runner.request({ name: "session.stop", sessionId }, 5_000).catch(() => undefined);
  }

  /**
   * Re-open a session the runner no longer hosts (runner restart, stopped session) through the
   * provider's resume token, optionally starting a turn. Throws on failure. A session whose
   * workspace was never prepared (its first start failed) gets it prepared now, as at its first
   * start: a fork its worktree, any other session the workspace it asked for. It never runs in
   * the project folder in its place. A handoff whose brief no start delivered yet (§9) sends it
   * now, ahead of `input`.
   */
  async resume(session: Session, input?: UserInput, isStopped?: () => boolean): Promise<void> {
    try {
      await this.resumeInner(session, input, isStopped);
    } catch (error) {
      // Stopped while queued/preparing (see `throwIfStopped`): a silent no-open, not a failure.
      if (error instanceof StartCancelled || error instanceof StartCancelledError) return;
      throw error;
    }
  }

  private async resumeInner(
    session: Session,
    input?: UserInput,
    isStopped?: () => boolean,
  ): Promise<void> {
    // A start already owns this session: refuse instead of opening it twice, and never report
    // the message as delivered (the caller keeps it).
    if (this.starts.has(session.id))
      throw new ServiceError(409, "session_exists", "The session is already starting");
    const more = { ...(input ? { input } : {}), ...(isStopped ? { isStopped } : {}) };
    const unprepared = this.pendingForkStart(session) ?? this.pendingWorkspaceStart(session);
    if (unprepared) {
      await this.start(session.id, { ...unprepared, ...more });
      return;
    }
    // A container session whose start failed has none: it gets one now, never runs elsewhere.
    const project = session.projectId ? this.deps.projects.get(session.projectId) : null;
    if (session.worktreeRemovedAt && session.workspace?.backup) {
      session = (await this.restoreWorktree(session)).session;
    }
    if (this.deps.sandboxes?.wants(session, project)) {
      await this.start(session.id, {
        workspace: { mode: "worktree" },
        ...more,
      });
      return;
    }
    const attempt = this.beginAttempt(session.id);
    // A start already owns this session: refuse instead of opening it twice. The caller keeps
    // its message (a queued one is delivered when that start settles).
    if (!attempt) throw new ServiceError(409, "session_exists", "The session is already starting");
    try {
      const runner = runnerForSession(this.deps, session.id);
      attempt.begin("waiting", "connecting to the runner", 30_000);
      await attempt.run(this.requireRunner(runner));
      const release = await this.takeStartSlot(runner, attempt, session.role);
      const bootBegan = Date.now();
      try {
        this.throwIfStopped(session.id, isStopped);
        attempt.begin("workspace", "restoring the worktree", PREPARE_TIMEOUT_MS);
        const { session: current, setupNote } = await attempt.run(this.restoreWorktree(session));
        const brief = this.pendingBrief(session.id);
        const first = brief ? withHandoffBrief(brief, input) : input;
        this.throwIfStopped(session.id, isStopped);
        this.setStartRetry(session.id, first, undefined);
        const result = await this.open(
          runner,
          current,
          withSetupNote(first, setupNote),
          undefined,
          bootBegan,
          attempt,
        );
        this.throwIfStopped(session.id, isStopped);
        if (attempt.aborted) throw new StartCancelledError("superseded");
        if (brief) this.briefDelivered(session.id);
        this.deps.repo.update(session.id, (s) => ({
          ...s,
          resumeToken: result.resumeToken ?? s.resumeToken,
          runnerId: runner.runnerId() ?? s.runnerId,
          status: s.status === "starting" ? (first ? "running" : "idle") : s.status,
        }));
        this.clearStartRetry(session.id);
      } finally {
        release();
      }
    } finally {
      this.endAttempt(session.id, attempt);
    }
  }

  /**
   * Recreate a worktree that cleanup removed (§9), at the same path from the session's branch,
   * running the project's setup again. A no-op for sessions that still have their worktree.
   */
  async restoreWorktree(session: Session): Promise<{ session: Session; setupNote: string | null }> {
    if (!session.worktreeRemovedAt) return { session, setupNote: null };
    const { repo } = this.deps;
    if (session.workspace?.backup) {
      const { sandboxes, projects, runner } = this.deps;
      const project = session.projectId ? projects.get(session.projectId) : null;
      if (!sandboxes || !project || sandboxes.target(project) !== "upstash-box")
        throw new ServiceError(409, "runner_required", "Restore this workspace on Upstash Box.");
      return repo.exclusive([session.id], async () => {
        const s = repo.get(session.id);
        if (!s.worktreeRemovedAt || s.runnerId || !s.workspace?.backup || s.workspace.releasing)
          throw new ServiceError(409, "workspace_busy", "Box workspace state changed.");
        const provider = runner.providers().find((p) => p.id === s.provider);
        const runnerId = await sandboxes.place(s, project, provider);
        const restored = repo.update(s.id, (current) => ({
          ...current,
          runnerId,
          resumeToken: null,
          worktreeRemovedAt: null,
          workspace: { ...current.workspace, paused: false, releasing: false },
        }));
        return { session: restored, setupNote: null };
      });
    }
    const owner = repo.get(session.workspace?.owner ?? session.id);
    if (!owner.worktreePath || !owner.worktreeRemovedAt)
      throw new Error("The shared checkout cannot be restored safely");
    const ids = repo
      .inFolder(owner.worktreePath)
      .filter((s) => s.id === owner.id || s.workspace?.owner === owner.id)
      .map((s) => s.id);
    return repo.exclusive(ids, async () => {
      const result = await this.restoreOwner(owner);
      return { session: repo.get(session.id), setupNote: result.setupNote };
    });
  }
  private async restoreOwner(session: Session) {
    if (!session.worktreeRemovedAt || !session.worktreePath || !session.projectId) {
      return { session, setupNote: null };
    }
    await this.deps.beforeAllocate?.();
    const project = this.deps.projects.get(session.projectId);
    const runner = runnerForSession(this.deps, session.id);
    const result = await runner.request(
      {
        name: "workspace.prepare",
        sessionId: session.id,
        repoPath: project.path,
        strategy: "worktree",
        path: session.worktreePath,
        recovery: session.workspace?.recovery,
        requireExistingBranch: !session.workspace?.recovery,
        branch: session.branch ?? undefined,
        baseRef: session.baseBranch ?? project.defaultBranch ?? undefined,
        setupCommands: [],
        seenSetups: seenSetups(project),
      },
      PREPARE_TIMEOUT_MS,
    );
    this.deps.log?.(`session ${session.id}: recreated worktree ${result.cwd}`);
    const ids = this.deps.repo
      .inFolder(session.worktreePath)
      .filter((s) => s.id === session.id || s.workspace?.owner === session.id)
      .map((s) => s.id);
    this.deps.repo.workspaceUpdate(ids, (s) => ({
      ...s,
      cwd: result.cwd,
      worktreePath: s.id === session.id ? result.cwd : null,
      branch: result.branch ?? s.branch,
      worktreeRemovedAt: null,
      updatedAt: new Date().toISOString(),
      workspace: { ...s.workspace, releasing: false, retired: false },
    }));
    this.deps.allocated?.(result.cwd);
    const updated = this.deps.repo.get(session.id);
    return {
      session: updated,
      setupNote: await settleSetup(this.gate(runner), updated, project, result),
    };
  }

  /** What settles setup the runner held (`setup-gate.ts`). */
  private gate(runner: RunnerPort) {
    return { inbox: this.deps.inbox, runner, timeoutMs: PREPARE_TIMEOUT_MS };
  }

  /**
   * Mark a session failed with an inbox item explaining why. A provider that refused to open it
   * (`open_failed`) was reported by the runner first, as the process crash that raised the item
   * (or updated the session's open one), so no second item is raised for the same failure.
   */
  fail(sessionId: string, key: string, error: unknown): void {
    const message = errorMessage(error);
    this.deps.log?.(`session ${sessionId}: ${message}`);
    const found = this.deps.repo.find(sessionId);
    if (!found) return;
    const session = this.deps.repo.update(sessionId, (s) =>
      s.status === "stopped" ? s : { ...s, status: "failed" },
    );
    // A failed session's approvals can no longer be answered (#29); its deferred ask_user
    // questions stay, since an answer arrives as a message.
    this.deps.repo.cancelOpenRequests(sessionId, false);
    if (runnerErrorCode(error) === "open_failed") return;
    this.deps.inbox.raiseRunFailed(session, key, message);
  }

  /**
   * The env a session's agent process gets: sandbox credentials (given, or fetched for a
   * runner that needs them), plus the keychain values of a registered ACP agent's env vars.
   * Undefined when neither applies. The ACP values are handed to the process only, never
   * stored.
   */
  private async sessionEnv(
    runner: RunnerPort,
    session: Session,
    supplied?: Record<string, string>,
  ): Promise<Record<string, string> | undefined> {
    const credentials = supplied ?? (await this.credentials(runner, session));
    const acp = await this.deps.acpEnv?.(session.provider);
    if (!credentials && !acp) return undefined;
    return { ...credentials, ...acp };
  }

  private async credentials(runner: RunnerPort, session: Session) {
    if (!clonesWorkspaces(runner)) return undefined;
    const remote = runner.providers().find((p) => p.id === session.provider)?.capabilities;
    if (remote?.credentialFree) return undefined;
    // A remote hello cannot expand the server's allowlist for a provider.
    const capabilities = this.deps.runner
      .providers()
      .find((p) => p.id === session.provider)?.capabilities;
    const identity =
      this.deps.sandboxes?.recordFor?.(session)?.pool?.identity ?? session.boxIdentity;
    const env =
      (identity === "subscription" ? undefined : remoteEnv(session.provider, capabilities)) ??
      (identity !== "delegated" && capabilities
        ? await this.deps.sandboxes?.deviceCredentials?.(session, capabilities)
        : undefined);
    if (!env)
      throw new ServiceError(
        400,
        "sandbox_credentials_unavailable",
        "This runner needs a supported delegated credential or an enabled device sign-in.",
      );
    return env;
  }

  /**
   * Keep what a start with a first message needs, for a retry of a start that failed only
   * because the PC was busy.
   */
  private setStartRetry(
    sessionId: string,
    input: UserInput | undefined,
    workspace: WorkspaceRequest | undefined,
  ): void {
    if (!input) return;
    this.deps.repo.setStartMeta(sessionId, (m) => {
      const base = m ?? {
        workspaceMode: "worktree",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
      };
      return { ...base, startRetry: { input, workspace } };
    });
  }

  /** Forget the kept first message, once the start succeeded or is no longer retryable. */
  private clearStartRetry(sessionId: string): void {
    this.deps.repo.setStartMeta(sessionId, (m) => {
      const base = m ?? {
        workspaceMode: "worktree",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
      };
      return { ...base, startRetry: null };
    });
  }

  /**
   * Open the provider session on the runner (`session.start`) with a freshly minted MCP token,
   * then retire the tokens no running process holds (§8.3). Started: the session's other
   * tokens (their processes are gone). Refused because the session already runs or is being
   * opened (`session_exists`, a second resume racing the first after a restart): only the new
   * token, since that process holds an earlier one. Could not be opened: all of them, nothing
   * runs. Any other failure (a timeout, a lost connection, an error once the process ran)
   * retires nothing: a process may hold the new token or an earlier one; the next open or the
   * session's end retires them.
   *
   * A start the runner answered too late, though a turn of the session already started meanwhile
   * (its events came first), did open it: it counts as opened, with the resume token its events
   * carry, rather than failing a session that is working.
   */
  private async open(
    runner: RunnerPort,
    session: Session,
    input: UserInput | undefined,
    supplied: Record<string, string> | undefined,
    bootBegan: number,
    attempt: StartAttempt,
  ) {
    attempt.begin("opening", "preparing the agent", SIDE_STEP_MS);
    const env = await attempt.run(this.sessionEnv(runner, session, supplied));
    const token = runner.mcpProxyUrl()
      ? this.deps.tokens.mint({
          role: session.role,
          sessionId: session.id,
          projectId: session.projectId,
        })
      : null;
    this.markVendorHistory(runner, session);
    session = this.repairModel(runner, session);
    const turnsBefore = this.deps.repo.turnCount(session.id);
    // Adaptive, queue-aware budget (#114): sized from measured `session.start` latency,
    // the slots active and waiting on this runner, and the core count; its clock runs
    // from the slot being taken (`bootBegan`), so queue time is not charged against it.
    // The same remaining budget goes to the runner, whose own open watchdog is slightly
    // shorter, so its step/elapsed verdict normally lands first.
    const pinned = this.deps.startTimeoutMs;
    const budgetMs = adaptiveStartBudgetMs({
      floorMs: pinned ?? START_BUDGET_FLOOR_MS,
      capMs: pinned ?? START_BUDGET_CAP_MS,
      measuredP95Ms: this.startLatencies.p95(),
      activeStarts: this.slots.activeFor(slotKey(runner)),
      waitingStarts: this.slots.waitingFor(slotKey(runner)),
      cores: availableParallelism(),
    });
    const timeoutMs = remainingStartBudgetMs(budgetMs, Date.now() - bootBegan);
    const openBegan = Date.now();
    attempt.begin("opening", undefined, timeoutMs);
    try {
      const result = await attempt.run(
        runner.request(
          {
            name: "session.start",
            sessionId: session.id,
            providerId: session.provider,
            options: {
              ...this.sessionOptions(session, token),
              ...(env ? { env } : {}),
            },
            input,
            timeoutMs,
          },
          timeoutMs,
        ),
        // The open answered after its deadline: stop what it opened, never a zombie start.
        () => this.stopLateOpen(runner, session.id),
      );
      this.startLatencies.push(Date.now() - openBegan);
      if (token) this.deps.tokens.revokeSession(session.id, token);
      setUnanswered(this.deps.repo, session.id, null);
      return result;
    } catch (error) {
      const code = runnerErrorCode(error);
      // A start the runner did not answer in its budget says which step, how long and
      // what it gave up with (#114) — appended to the runner's own words, code intact,
      // so the unanswered-start recording below still recognizes it.
      if (unansweredCode(error) && error instanceof Error && !error.message.includes("step=")) {
        const detail = startTimeoutDetail({
          step: "opening",
          elapsedMs: Date.now() - openBegan,
          budgetMs: timeoutMs,
          attempt: 1,
          maxAttempts: 1,
        });
        error.message += ` (${detail}; retry: start the session again — it continues the same session)`;
      }
      if (token && code === "session_exists") this.deps.tokens.revoke(token);
      if (token && NOTHING_RUNS.has(code ?? "")) this.deps.tokens.revokeSession(session.id);
      if (unansweredCode(error) && this.deps.repo.turnCount(session.id) > turnsBefore) {
        this.deps.log?.(`session ${session.id}: ${errorMessage(error)}, but its turn started`);
        setUnanswered(this.deps.repo, session.id, null);
        return { resumeToken: null };
      }
      throw error;
    }
  }

  /**
   * The session's model as this start may use it. A stored model the provider no longer lists
   * under that name (an alias renamed, a model moved) is first matched to what it lists now.
   * Then the owner's free-models-only directive is applied: a model that isn't free gives way
   * to the next free model of the same provider, else of another configured free provider
   * (the session keeps its history, branch and task), and a start with no free model anywhere
   * refuses with a named reason so the launcher queues it instead of running a paid one. A
   * move is recorded in `startMeta.modelFallback` (what was asked, where it runs, why), so it
   * is never silent. Only a list the provider really gave can move a session: while it could not
   * be read, the start waits the same way. This is the last gate before `session.start`, so it covers a new session,
   * a resume, a retry and every fallback alike.
   */
  private repairModel(runner: RunnerPort, session: Session): Session {
    const provider = runner.providers().find((p) => p.id === session.provider);
    if (!provider) return session;
    let current = session;
    const project = this.projectOf(session);
    // Turning a source off stops new work on it; a session that already worked there stays.
    const keepsSource = this.deps.repo.turnCount(session.id) > 0;
    const own = findModel(provider, session.model)?.id;
    const catalog = runner.providers().map((p) =>
      keepsSource && p.id === session.provider
        ? {
            ...p,
            models: p.models.map((m) => (m.id === own ? ignoringTurnedOff(m) : m)),
          }
        : p,
    );
    const targetOf = (s: Session) =>
      freeSessionTarget(
        catalog,
        { provider: s.provider, model: s.model, effort: s.effort },
        {
          approvedPaidModels: this.deps.approvedPaidModels?.(),
          allow: (p, m) =>
            (s.role !== "agent" ||
              s.autonomy !== "read_only" ||
              p.capabilities.readOnly === true) &&
            (!projectBlocksTraining(project) || modelTrainingOf(p, m.id) !== "may-train"),
        },
      );
    if (provider.modelsChecked === false) {
      // The list is old or a placeholder: a model it calls free may run, but one it lacks isn't
      // known to be gone, so the start waits for a finished check instead of moving for good.
      const known = targetOf(session);
      if ("blocked" in known || known.fellBack) {
        throw new ServiceError(
          409,
          "no_free_model",
          `${provider.displayName}'s model list could not be checked yet, so it is not known whether a free model can run session ${session.id}. CodeDen checks again and starts it automatically; its model is kept.`,
        );
      }
    }
    if (session.model && provider.models.length > 0 && !findModel(provider, session.model)) {
      const resolved = resolveModel([provider], {
        provider: session.provider,
        model: session.model,
      });
      if (resolved.ok) {
        this.deps.log?.(
          `session ${session.id}: model "${session.model}" is now "${resolved.model}"`,
        );
        current = this.deps.repo.update(session.id, (s) => ({ ...s, model: resolved.model }));
      } else if (!session.model.includes("/")) {
        // A short id that matches nothing (or several models) is refused with the full
        // references: it is never silently resolved to another provider's model.
        throw new ServiceError(400, "unknown_model", resolved.message);
      }
    }
    // An empty list that was really read has no free model: move or wait. One nobody vouches for
    // can't be judged.
    if (provider.models.length === 0 && !provider.modelsChecked) return current;
    const target = targetOf(current);
    if ("blocked" in target) {
      // The start queues and retries this (never fails); the message is its waiting reason.
      throw new ServiceError(
        409,
        "no_free_model",
        `No free model can run session ${current.id} on ${provider.displayName}: ${target.blocked}. Agents may only use free models from OpenCode, OpenCode Go and the providers set up in Pi; this session starts automatically when one is listed.`,
      );
    }
    if (!target.fellBack) return current;
    this.deps.log?.(
      `session ${current.id}: "${current.model ?? "the provider default"}" is not an allowed free model; using "${target.provider}/${target.model}"`,
    );
    if (target.provider !== current.provider || target.model !== current.model) {
      // The move is on the record (get_session shows it), with the reason the policy gave.
      this.deps.repo.setStartMeta(current.id, (m) => ({
        ...(m ?? defaultMeta({ mode: "worktree" })),
        modelFallback: {
          from: { provider: current.provider, model: current.model },
          to: { provider: target.provider, model: target.model },
          reason: target.reason,
          at: new Date().toISOString(),
        },
      }));
    }
    const effort = target.effort;
    if (target.provider !== current.provider) {
      // The resume token belongs to the old provider's conversation; the new one starts fresh
      // from CodeDen's own transcript, so the session keeps its history, branch and task.
      return this.deps.repo.update(current.id, (s) => ({
        ...s,
        provider: target.provider,
        model: target.model,
        effort,
        speed: null,
        resumeToken: null,
      }));
    }
    return this.deps.repo.update(current.id, (s) => ({ ...s, model: target.model, effort }));
  }

  /**
   * Mark a session whose provider hides its conversations from its own apps as it goes
   * (`StoredStartMeta.vendorHistory`): from now on the runner-start sweep covers it.
   */
  private markVendorHistory(runner: RunnerPort, session: Session): void {
    const provider = runner.providers().find((p) => p.id === session.provider);
    if (!provider?.capabilities.vendorHistory) return;
    const meta = this.deps.repo.find(session.id)?.startMeta;
    if (!meta || meta.vendorHistory) return;
    this.deps.repo.setStartMeta(session.id, (m) => ({ ...(m ?? meta), vendorHistory: true }));
  }

  /**
   * Provider options for a start or resume: model, effort, autonomy, plan mode, cwd, the
   * CodeDen system prompt, and, given the session's MCP token, CodeDen's MCP server through the
   * runner's local proxy. A session still planning reopens in plan mode; one whose plan was
   * approved reopens at its permission level. A project that turned off `CI=true` for its
   * agents (`agentCiEnv`) sends `ciEnv: false`.
   */
  sessionOptions(session: Session, mcpToken: string | null = null): SessionOptions {
    const project = this.projectOf(session);
    const runner = runnerForSession(this.deps, session.id);
    const proxyUrl = runner.mcpProxyUrl();
    const mcpServers: McpServerConfig[] = [];
    if (proxyUrl && mcpToken) {
      mcpServers.push({
        transport: "http",
        name: MCP_SERVER_NAME,
        url: proxyUrl,
        headers: { Authorization: `Bearer ${mcpToken}` },
        toolTimeoutSec: 600,
        trusted: true,
      });
    }
    return SessionOptions.parse({
      sessionId: session.id,
      role: session.role,
      cwd: session.cwd,
      // The project's own folder, for config its worktree lacks (#643); a sandbox's runner works
      // in its own clone and can't see it.
      ...(project && !clonesWorkspaces(runner) ? { projectDir: project.path } : {}),
      model: session.model ?? undefined,
      effort: session.effort ?? undefined,
      speed: session.speed ?? undefined,
      autonomy: allowedLevel(session.autonomy, session),
      planMode: session.planMode ?? false,
      resumeToken: session.resumeToken ?? undefined,
      // Idle suspension (#99): 0 for an exempt role (or the setting off), so its process stays.
      ...(this.deps.idleSuspend ? { idleSuspendMs: this.idleSuspendMs(session.role) } : {}),
      systemPrompt: this.systemPrompt(session, project),
      // The orchestrator and PMs never write project code (§11.2). Agent sessions at the
      // `read_only` level carry it in `autonomy`, so it can change live.
      readOnly: session.role !== "agent",
      ...(clonesWorkspaces(runner)
        ? {}
        : {
            codedenHome: this.deps.home,
            codedenWorktreeRoots: worktreeRootsOf(this.deps),
            artifactsDir: this.deps.artifacts?.sessionDir(session.id),
            toolServers: this.deps.toolServers?.(session),
          }),
      mcpServers,
      ...preToolHooksOf(session, project),
      // A model known to may train (#10, #94) gets no sibling-worktree allowance under the
      // home: sent with the session so its policy can withdraw it (see `inWorktrees`).
      ...(this.modelMayTrain(session) ? { modelMayTrain: true } : {}),
      ...this.sharedSkills(session, project),
      ...(ownBranch(session) ? { ownBranch: ownBranch(session) } : {}),
      // Full's allow rules: gh writes to the project's own repo, and never a lease push of
      // its default branch. A local or non-GitHub project has no own repo to name.
      ...(project?.kind === "github"
        ? {
            ownRepo: `${project.github.owner}/${project.github.repo}`,
            defaultBranch: project.github.defaultBranch,
          }
        : {}),
      ...(project?.agentCiEnv === false ? { ciEnv: false } : {}),
      ...(this.deps.repositoryAgentConfig?.() ? { allowRepositoryAgentConfig: true } : {}),
    });
  }

  /**
   * The groups' skills for an agent session in a workspace of its own (a worktree, or a
   * sandbox's clone): the runner writes them there and removes the copies the groups no longer
   * list, so a project that left its group loses them on the next open. Sent as an empty list
   * when there are none, so stale copies are cleaned up. A session in the project's own
   * checkout (or a PM) gets none: CodeDen never adds files to the user's folder.
   */
  private sharedSkills(session: Session, project: Project | null) {
    const groups = this.deps.groups?.();
    if (!groups || !project || session.role !== "agent") return {};
    const ownWorkspace =
      session.worktreePath !== null || clonesWorkspaces(runnerForSession(this.deps, session.id));
    if (!ownWorkspace) return {};
    return {
      sharedSkills: groups.sharedSkillsFor(project.id, {
        modelMayTrain: this.modelMayTrain(session),
      }),
    };
  }

  /** Whether the session's model is known to may train on what it is sent (#10, #94). */
  private modelMayTrain(session: Session): boolean {
    const provider = runnerForSession(this.deps, session.id)
      .providers()
      .find((p) => p.id === session.provider);
    return modelTrainingOf(provider, session.model) === "may-train";
  }

  /**
   * The CodeDen system prompt, plus the token saver note at the session's level (#602). The note
   * goes only to providers with `capabilities.systemPrompt`, where it holds on resume and after
   * compaction; the others get CodeDen's prompt unchanged.
   */
  private systemPrompt(session: Session, project: Project | null): string {
    const group = project ? (this.deps.groups?.().promptMemoryGroup(project.id) ?? null) : null;
    const base = codedenSystemPrompt(session, project, group);
    // Durable project memory (#84) rides the base prompt: it only has to reach the first
    // prompt, unlike the token saver note, which must hold for the whole conversation.
    const memory = session.projectId ? this.deps.projectMemory?.(session.projectId) : null;
    const skills = projectSkillsNote(session.cwd);
    // The repository map is opt-in per project: it costs time at every start (measured in
    // `docs/competitive-gaps.md` §13), so only a project that asked for it pays.
    let map: string | null = null;
    if (session.role === "agent" && project && readProjectConfig(project.path)?.repoMap) {
      const built = buildRepoMap(session.cwd, undefined, { rank: true });
      this.deps.log?.(
        `session ${session.id}: repo map ${built.files} files, ${built.symbols} symbols, ${built.text.length} chars, ${built.durationMs} ms${built.truncated ? `, truncated by ${built.truncatedBy ?? "cap"}` : ""}`,
      );
      if (built.text) {
        const more = built.truncated ? " (truncated)" : "";
        map = [
          `Repository map${more}: files with their top-level symbols. Read a file before you rely on its details; the map is an index, not the code.`,
          built.text,
        ].join("\n");
      }
    }
    const withMemory = [base, memory, skills, this.workflowNote(session, project), map]
      .filter(Boolean)
      .join("\n\n");
    const decisions = this.decisionsPrompt(session.projectId);
    const withDecisions = decisions ? `${withMemory}\n\n${decisions}` : withMemory;
    const settings = this.deps.tokenSaver?.();
    if (!settings) return withDecisions;
    const provider = runnerForSession(this.deps, session.id)
      .providers()
      .find((p) => p.id === session.provider);
    if (!provider?.capabilities.systemPrompt) return withDecisions;
    const note = tokenSaverNote(tokenSaverLevel(settings, session.role, session.projectId));
    return note ? `${withDecisions}\n\n${note}` : withDecisions;
  }

  /**
   * The bundled workflow skills' index, for agent sessions that can read this machine's files.
   * A group's shared skill of the same name replaces the bundled one.
   */
  private workflowNote(session: Session, project: Project | null): string | null {
    const home = this.deps.workflowSkillsHome?.();
    if (!home || session.role !== "agent") return null;
    const runner = runnerForSession(this.deps, session.id);
    if (clonesWorkspaces(runner) || isRemoteRunner(runner)) return null;
    const shared = project
      ? (this.deps.groups?.().sharedSkillsFor(project.id, {
          modelMayTrain: this.modelMayTrain(session),
        }) ?? [])
      : [];
    return workflowSkillsNote(
      session.cwd,
      home,
      shared.map((s) => s.name),
    );
  }

  /**
   * Owner decisions active for this session (#216): global + this project, newest per topic.
   * Injected at start/resume; a running session sees updates on its next resume/restart.
   */
  private decisionsPrompt(projectId: string | null): string | null {
    const active = this.deps.decisions?.activeForSession(projectId) ?? [];
    if (active.length === 0) return null;
    const lines = active.map((d) => {
      const scope = d.scope.kind === "global" ? "global" : "this project";
      return `- [${scope}] ${d.topic}: ${d.body}`;
    });
    return [
      "## Owner decisions",
      "",
      "Follow these decisions. They were recorded by the owner; a newer decision on the same topic replaces an older one. Do not ignore, edit, or delete them.",
      ...lines,
    ].join("\n");
  }

  /** This role's idle-suspension threshold in ms (0: exempt, or the setting is off). */
  private idleSuspendMs(role: Session["role"]): number {
    const settings = this.deps.idleSuspend?.();
    if (!settings || settings.exemptRoles.includes(role)) return 0;
    return settings.minutes * 60_000;
  }

  /** A fork's workspace plan while its worktree doesn't exist yet (`ForkStart`). */
  private pendingForkStart(session: Session): ForkStart | null {
    if (session.worktreePath) return null;
    return this.deps.repo.find(session.id)?.startMeta?.forkStart ?? null;
  }

  /** The workspace a start asked for while it isn't prepared yet (`workspaceStart`). */
  private pendingWorkspaceStart(session: Session): { workspace: WorkspaceRequest } | null {
    const workspace = this.deps.repo.find(session.id)?.startMeta?.workspaceStart;
    return workspace ? { workspace } : null;
  }

  /**
   * Keep the workspace this start asks for until it is prepared (`workspaceStart`), before
   * anything can fail. A fork keeps its own plan (`forkStart`).
   */
  private keepWorkspaceStart(sessionId: string, opts: LaunchOptions): void {
    if (opts.fork) return;
    this.deps.repo.setStartMeta(sessionId, (m) => ({
      ...defaultMeta(opts.workspace),
      ...m,
      workspaceStart: opts.workspace,
    }));
  }

  /**
   * A handoff's brief that no start has delivered yet (§9). A session that has had a turn got
   * it already (a start that timed out after the runner took it), so it is dropped then.
   */
  private pendingBrief(sessionId: string): UserInput | null {
    const brief = this.deps.repo.find(sessionId)?.startMeta?.handoffBrief ?? null;
    if (brief && this.deps.repo.turnCount(sessionId) > 0) {
      this.briefDelivered(sessionId);
      return null;
    }
    return brief;
  }

  /** The brief reached the provider: later starts are plain resumes. */
  private briefDelivered(sessionId: string): void {
    this.deps.repo.setStartMeta(sessionId, (m) => ({
      ...(m ?? defaultMeta({ mode: "worktree" })),
      handoffBrief: null,
    }));
  }

  /** The session's project for its system prompt; null without one (or once it is gone). */
  private projectOf(session: Session): Project | null {
    if (!session.projectId) return null;
    try {
      return this.deps.projects.get(session.projectId);
    } catch {
      return null;
    }
  }

  private async requireRunner(runner: RunnerPort): Promise<void> {
    const ok = await runner.waitForConnection(this.deps.connectTimeoutMs ?? 15_000);
    if (!ok) throw runnerUnavailable(runner);
  }

  private async prepareWorkspace(
    runner: RunnerPort,
    session: Session,
    project: Project | null,
    req: WorkspaceRequest,
    fork?: LaunchFork,
  ): Promise<PreparedWorkspace> {
    if (!project) {
      if (clonesWorkspaces(runner))
        return plain((await runner.request({ name: "workspace.role" })).cwd);
      mkdirSync(this.deps.orchestratorDir, { recursive: true });
      return plain(this.deps.orchestratorDir);
    }
    // A sandbox's runner works in its own clone, at a path it chooses (§9.1).
    if (clonesWorkspaces(runner)) {
      return prepareCloneWorkspace(this.deps.git, runner, session, project, req, {
        fork: fork !== undefined,
        gate: this.gate(runner),
        buildCache: buildCacheEnv(project),
      });
    }
    if (req.mode === "worktree") await this.deps.beforeAllocate?.();
    if (req.mode === "repo_root") return plain(project.path);
    if (req.mode === "existing") {
      if (
        req.path &&
        this.deps.repo
          .inFolder(req.path)
          .some((s) => this.deps.repo.moving(s.id) || s.workspace?.releasing)
      )
        throw new ServiceError(409, "workspace_busy", "Workspace is changing");
      if (!req.path || !existsSync(req.path)) {
        throw new ServiceError(400, "workspace_missing", `Folder not found: ${req.path ?? ""}`);
      }
    }
    const worktreesDir = worktreesDirOf(this.deps);
    if (req.mode === "worktree") {
      // A linked configured folder (#172) would put git on another drive while
      // the stored path names the link; refuse it here with the reason.
      const linked = linkedComponent(worktreesDir, this.deps.home);
      if (linked) throw new ServiceError(400, "worktrees_linked", worktreeLinkMessage(linked));
    }
    const path =
      req.mode === "existing"
        ? (req.path as string)
        : // A session keeps the workspace it already has (wherever the workspaces root
          // points now), so a retry reattaches to its own worktree and changes.
          req.mode === "worktree" && session.worktreePath
          ? session.worktreePath
          : join(worktreesDir, project.slug, session.id.slice(0, 8));
    const branch =
      req.branch ??
      (req.mode === "worktree"
        ? `codeden/${slugWords(session.title ?? session.purpose, 5, 40)}-${session.id.slice(0, 4)}`
        : undefined);
    const baseRef = req.baseRef ?? project.defaultBranch ?? undefined;
    // A new worktree of a GitHub project starts from the freshly fetched default branch when the
    // local one is merely behind (§9); the pull request still targets the default branch.
    const fetch =
      req.fetch ?? (project.kind === "github" && req.mode === "worktree" && !req.baseRef);
    const buildCache = buildCacheEnv(project);
    try {
      const result = await runner.request(
        {
          name: "workspace.prepare",
          sessionId: session.id,
          repoPath: project.path,
          strategy: req.mode,
          path,
          branch,
          baseRef,
          setupCommands: req.setupCommands ?? [],
          seenSetups: seenSetups(project),
          ...(buildCache ? { buildCache } : {}),
          ...(fetch ? { fetch: true } : {}),
          ...(fork?.restoreCheckpoint ? { restoreCheckpoint: fork.restoreCheckpoint } : {}),
        },
        PREPARE_TIMEOUT_MS,
      );
      return {
        cwd: result.cwd,
        worktreePath: req.mode === "worktree" ? result.cwd : null,
        created: result.created,
        newBranch: result.newBranch,
        branch: result.branch,
        baseBranch: fork ? fork.baseBranch : (baseRef ?? null),
        fallback: null,
        setupNote: await settleSetup(this.gate(runner), session, project, result),
      };
    } catch (error) {
      const code = runnerErrorCode(error);
      if (code === "worktree_in_use" || code === "worktree_locked") {
        // Name the session whose worktree holds the branch, not only its path.
        const other = branch
          ? this.deps.repo
              .list({ projectId: project.id })
              .find(
                (s) =>
                  s.id !== session.id &&
                  s.branch === branch &&
                  s.worktreePath &&
                  !s.worktreeRemovedAt,
              )
          : undefined;
        if (other)
          throw new ServiceError(
            409,
            code,
            `The worktree at ${other.worktreePath} belongs to "${other.title ?? other.purpose}" (session ${other.id}). ${errorMessage(error)}`,
          );
      }
      // A fork needs its own worktree (the source's code); it never falls back to the root.
      if (fork || code !== "not_implemented") throw error;
      if (req.mode === "existing") return plain(path);
      return {
        ...plain(project.path),
        fallback: "This runner cannot create worktrees yet; the session runs in the repo root.",
      };
    }
  }
}

/** Start slots are per machine: the runner that will host the agent. */
function slotKey(runner: RunnerPort): string {
  return runner.runnerId() ?? "home";
}

function worktreesDirOf(deps: LauncherDeps): string {
  return typeof deps.worktreesDir === "function" ? deps.worktreesDir() : deps.worktreesDir;
}

function worktreeRootsOf(deps: LauncherDeps): string[] {
  return deps.worktreeRoots ? [...deps.worktreeRoots()] : [worktreesDirOf(deps)];
}

function plain(cwd: string): PreparedWorkspace {
  return {
    cwd,
    worktreePath: null,
    created: false,
    branch: null,
    baseBranch: null,
    fallback: null,
    setupNote: null,
  };
}

function defaultMeta(workspace: WorkspaceRequest) {
  return { workspaceMode: workspace.mode, workspaceFallback: null, forced: null, queuedBehind: [] };
}
