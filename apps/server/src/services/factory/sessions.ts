import { randomUUID } from "node:crypto";
import {
  type DiscoveryArea,
  type FactoryItem,
  freeModelBlockReason,
  isActiveSession,
  modelUnavailable as listedModelUnavailable,
  type ModelInfo,
  type ProviderInfo,
  type ReasoningEffort,
  type Session,
  StartSessionRequest,
  type StartSessionRequestInit,
  type StartSessionResponse,
  type UserInput,
} from "@codeden/contracts";
import { errorMessage, ServiceError } from "../errors";
import { findModel } from "../providers/model-choice";
import { supportedSpeed } from "../providers/model-speed";
import type { RunnerPort } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import type { SessionService } from "../sessions/session-service";
import { type AgentChoice, DEFAULT_MODEL_ID, supportedEffort } from "./agent-choice";
import {
  type ProviderAvailability,
  type ProviderCause,
  type ProviderRunnable,
  TURNED_OFF,
  type Unavailable,
} from "./availability";
import { type BriefLessons, builderPrompt, NO_LESSONS, reviewerPrompt } from "./prompts";
import { localBrief } from "./prompts-local";
import { revertPrompt } from "./prompts-revert";
import { FACTORY_STARTER, isFactorySession } from "./starter";

/**
 * Whether a provider has a model that may run at all. Not `hasFreeModel`, which counts only
 * models CodeDen may pick unnamed: Freebuff and Capy are named-only, but their sessions run.
 */
export function offersRunnableModel(
  providers: readonly ProviderInfo[],
  providerId: string,
): boolean {
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return false;
  if (provider.models.length === 0) return true;
  return provider.models.some(
    (m) => !m.unavailable && freeModelBlockReason(m, providerId) === null,
  );
}

export { FACTORY_STARTER, isFactorySession };

/** A provider the runner offers, as a choice for new work (`FactorySessions.choices`). */
export interface ProviderChoice extends ProviderRunnable {
  id: string;
  /** Its name for people ("Antigravity CLI"). */
  name: string;
  /** False while providers haven't been detected yet, so `runnable` isn't known to be true. */
  checked: boolean;
}

/**
 * A brief or follow-up from the factory loop, recorded as the factory's so the transcript shows
 * it as a Markdown card headed "Factory" instead of the user's plain text.
 */
function brief(text: string): UserInput {
  return { text, attachments: [], from: "factory" };
}

/** A start in a project without a remote: every branch it names is in its own repository. */
function here(req: StartSessionRequestInit): StartSessionRequestInit {
  const { input, workspace } = req;
  const baseRef = workspace?.baseRef?.replace(/^origin\//, "");
  return {
    ...req,
    ...(input ? { input: { ...input, text: localBrief(input.text ?? "") } } : {}),
    ...(workspace
      ? { workspace: { ...workspace, fetch: false, ...(baseRef ? { baseRef } : {}) } }
      : {}),
  };
}

/** Where a factory session starts: a provider, and a model and effort when one is chosen. */
type StartOn = {
  provider: string;
  model: string | null;
  effort?: ReasoningEffort | null;
  speed?: AgentChoice["speed"];
  /** Chosen for this job: what it leaves open is the provider's default (`AgentWanted.own`). */
  own?: boolean;
};

/**
 * Statuses of sessions the kill switch stops: any that may still have an agent process. A
 * failed turn leaves its process running with its MCP token (#760), so only a session that
 * ended is skipped.
 */
const ENDED_STATUSES: ReadonlySet<string> = new Set(["stopped", "completed"]);

/**
 * How a session is stopped, one try after the other until its agent is gone. The runner sees to it
 * within the first: it asks the agent to end, and ends it when it doesn't. The second is for a
 * runner that didn't answer, or an agent that outlived even that.
 */
const STOP_TRIES: readonly { force?: boolean; timeoutMs: number }[] = [
  { timeoutMs: 15_000 },
  { force: true, timeoutMs: 10_000 },
];

/** Work key of the dark factory's scout (one long-lived session per project). */
export const SCOUT_WORK_KEY = "factory:scout";
/** Work key prefix of the scout's area reviewers ("lenses": one long-lived session per area). */
export const LENS_WORK_KEY_PREFIX = "factory:lens:";
/** Work key prefix of the independent reviewers of factory pull requests. */
export const REVIEW_WORK_KEY_PREFIX = "factory:review:";

/** Whether a session is busy with a turn (or about to start one). */
export function isBusy(s: Session): boolean {
  return isActiveSession(s);
}

/**
 * Whether a session holds an agent slot: busy, but not one waiting for a shared turn slot
 * (#3): that turn hasn't started in its project either, so it takes no `maxConcurrentSessions`.
 */
export function holdsSlot(s: Session): boolean {
  return isBusy(s) && s.workspace?.waiting?.kind !== "turn";
}

/**
 * Whether the session never ran a turn: its start failed before the provider saw its first input
 * (the runner left `session.start` unanswered, the workspace was never prepared, or the provider
 * refused to open it). A builder's brief is only that input, so such a builder has nothing to
 * carry on and nothing that ties its work to its provider (`recover.ts`, `provider-wait.ts`).
 */
export function neverRanTurn(repo: Pick<SessionRepo, "turnCount">, s: Session): boolean {
  return repo.turnCount(s.id) === 0;
}

export interface FactorySessionsDeps {
  sessions: SessionService;
  repo: SessionRepo;
  runner: RunnerPort;
  placement?: (
    p: import("@codeden/contracts").Project,
    provider: string,
    trusted: boolean,
  ) => { warm: boolean; reason?: string };
  remoteReady?: (id: string, projectId?: string) => boolean | undefined;
  availability: ProviderAvailability;
  /** Providers turned off in Settings (`settings.providers.disabled`): never chosen for new work. */
  disabled: () => readonly string[];
  /** Whether an agent may start on this work now: not when stopped, nor beside one that is left. */
  mayStart?: (projectId: string, workKey: string | null) => boolean;
  /** Whether the project's work is kept on this computer: no remote to fetch from (§9). */
  isLocal?: (projectId: string) => boolean;
  log?: (message: string) => void;
}

/** Starts and stops the factory's agent sessions through the normal session service (§8.2). */
export class FactorySessions {
  constructor(private readonly deps: FactorySessionsDeps) {}

  /** Factory sessions of a project, newest first. */
  list(projectId: string): Session[] {
    return this.deps.repo.list({ projectId, role: "agent" }).filter(isFactorySession);
  }

  /** All agent sessions of a project, including delegate children, newest first. */
  allAgents(projectId: string): Session[] {
    return this.deps.repo.list({ projectId, role: "agent" });
  }

  /**
   * Those of these sessions that are the project's factory's: the ones it started, and their
   * delegate children (one level), whose spend is this factory's work too (#385).
   */
  among(projectId: string, ids: readonly string[]): Set<string> {
    return this.deps.repo.agentsAmong(projectId, ids, (s) => {
      if (isFactorySession(s)) return true;
      const parent = s.parentSessionId && this.deps.repo.find(s.parentSessionId)?.session;
      return !!parent && parent.projectId === projectId && isFactorySession(parent);
    });
  }

  /**
   * Factory sessions holding a slot (`maxConcurrentSessions`) right now: working or about to
   * (`isActiveSession`), leaving out `except` (a session's own slot).
   */
  activeCount(projectId: string, except?: string): number {
    return this.list(projectId).filter((s) => s.id !== except && holdsSlot(s)).length;
  }

  /** A project's agent sessions still in the sidebar, newest first. */
  agents(projectId: string): Session[] {
    return this.deps.repo.openAgents(projectId);
  }

  placement(project: import("@codeden/contracts").Project, provider: string, trusted: boolean) {
    return this.deps.placement?.(project, provider, trusted) ?? { warm: false };
  }
  /** Providers the runner offers (the Fake provider only when nothing else is there). */
  registered(): string[] {
    const ids = this.deps.runner.providers().map((p) => p.id);
    const real = ids.filter((id) => id !== "fake");
    return real.length > 0 ? real : ids;
  }

  /**
   * Providers new factory sessions may use: offered by the runner, not turned off in Settings,
   * installed, signed in and not at a usage limit (see `ProviderAvailability`).
   */
  providers(projectId?: string): string[] {
    return this.registered().filter((id) => !this.blocked(id, projectId));
  }

  /** Registered providers that can't take new work, and why. */
  unavailable(projectId?: string): Array<{ provider: string } & Unavailable> {
    return this.registered().flatMap((provider) => {
      const u = this.blocked(provider, projectId);
      return u ? [{ provider, ...u }] : [];
    });
  }

  /** Why `provider` can't take new work: turned off in Settings, else what availability says. */
  private blocked(provider: string, projectId?: string, model?: string | null): Unavailable | null {
    if (this.deps.disabled().includes(provider)) return TURNED_OFF;
    const remote = this.deps.remoteReady?.(provider, projectId);
    if (remote === false) return { reason: "missing a supported runner credential", until: null };
    // A listed model whose sub-provider is not connected (#61) can't take new work; other
    // models of the same provider still can, so choice skips only this one (as it skips a
    // backed-off model, agent-choice/reviewer-choice).
    const listed = model
      ? listedModelUnavailable(findModel(this.provider(provider), model))
      : undefined;
    if (listed) return { reason: listed.reason, until: null };
    return this.deps.availability.unavailable(provider, { remote, model });
  }

  /** Why `model` of `provider` can't take new work now (null: it can). */
  modelUnavailable(provider: string, model: string | null): Unavailable | null {
    return this.blocked(provider, undefined, model);
  }

  /**
   * Whether new work can start on `provider` now and, if not, why and the fix (see
   * `ProviderAvailability.runnable`). A provider the runner doesn't offer, or one turned off in
   * Settings, can't run either.
   * Starts a background detection when the last one is old; never waits for it.
   */
  runnable(
    provider: string,
    opts: { ignoreFailures?: boolean; model?: string | null } = {},
  ): ProviderRunnable {
    this.deps.availability.refresh();
    const name = this.displayName(provider);
    const reason = !this.deps.runner.providers().some((p) => p.id === provider)
      ? "not offered by the runner"
      : this.deps.disabled().includes(provider)
        ? TURNED_OFF.reason
        : null;
    if (reason) {
      return {
        runnable: false,
        reason,
        until: null,
        detail: null,
        fix: null,
        message: `${name} is ${reason}`,
      };
    }
    // The owner's free-models-only directive: a provider with no free model can't take work,
    // whatever its subscription says. The picker and the start check the exact model again.
    if (!offersRunnableModel(this.deps.runner.providers(), provider)) {
      return {
        runnable: false,
        reason: "no free model available",
        until: null,
        detail:
          "Agents may only use free models from OpenCode, OpenCode Go and the providers set up in Pi",
        fix: null,
        message: `${name} has no free model available`,
      };
    }
    const remote = this.deps.remoteReady?.(provider);
    if (remote === false)
      return {
        runnable: false,
        reason: "missing a supported runner credential",
        detail: null,
        message: `${name} needs a runner credential`,
        until: null,
        fix: null,
      };
    return this.deps.availability.runnable(provider, name, { ...opts, remote });
  }

  /**
   * Every provider the runner offers, with whether new work can start on it now and why not
   * (`runnable`). `checked` is false while no detection has answered yet: then a provider that
   * looks runnable only hasn't been looked at.
   */
  async choices(): Promise<ProviderChoice[]> {
    const checked = await this.deps.availability.ensureDetected();
    return this.deps.runner.providers().map((p) => ({
      id: p.id,
      name: p.displayName,
      checked,
      ...this.runnable(p.id),
    }));
  }

  /**
   * Whether a person's action (Retry) can run on `provider` now. The factory's back-off after its
   * own sessions failed there doesn't apply, and before refusing, providers are detected again
   * and waited for, so a CLI just signed in or updated isn't refused from an old detection. A
   * person retrying on the provider also ends the factory's sign-in back-off there: they may
   * have just signed in (the next failure backs it off again).
   */
  async runnableNow(provider: string): Promise<ProviderRunnable> {
    this.deps.availability.recheck(provider);
    const cached = this.runnable(provider, { ignoreFailures: true });
    if (cached.runnable) return cached;
    await this.deps.availability.detectNow();
    return this.runnable(provider, { ignoreFailures: true });
  }

  /** The models a provider lists (aliases with the full ids they run), from the runner. */
  models(provider: string): ModelInfo[] {
    return this.deps.runner.providers().find((p) => p.id === provider)?.models ?? [];
  }

  /** A provider as the runner reports it, models included. */
  provider(id: string): ProviderInfo | undefined {
    return this.deps.runner.providers().find((p) => p.id === id);
  }

  /**
   * A start request's provider, and its model and effort only when chosen. An effort the model
   * doesn't offer is dropped (`supportedEffort`): the session runs at the model's default.
   */
  private on(
    agent: StartOn,
  ): Pick<StartSessionRequestInit, "provider" | "model" | "effort" | "speed" | "providerDefaults"> {
    const info = this.deps.runner.providers().find((p) => p.id === agent.provider);
    const asked = agent.model === DEFAULT_MODEL_ID ? null : agent.model;
    // Never leave the model to the provider: its own default can be a model it no longer
    // serves, which fails every turn with "Model unavailable". Pin the default instead.
    const model = asked ?? this.startableModel(agent.provider);
    const effort = supportedEffort(info, model, agent.effort);
    const speed = supportedSpeed(info, model, agent.speed);
    return {
      provider: agent.provider,
      ...(agent.provider !== "auto" ? { speed } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(agent.own ? { providerDefaults: true } : {}),
    };
  }

  /** The model a start on `provider` takes when none is chosen: its default, else the first that can run. */
  private startableModel(provider: string): string | null {
    const models = this.models(provider).filter((m) => m.id !== DEFAULT_MODEL_ID);
    const order = [...models.filter((m) => m.isDefault), ...models];
    const first = order.find((m) => !this.modelUnavailable(provider, m.id)) ?? order[0];
    return first?.id ?? null;
  }

  /** The provider's name for notes ("Codex"), from the runner's provider list. */
  displayName(id: string): string {
    return this.deps.runner.providers().find((p) => p.id === id)?.displayName ?? id;
  }

  /** Whether `provider`'s sessions cannot call CodeDen's tools, so its briefs ask for plain
   * replies instead (`plain-replies.ts`). Unknown providers are treated as tool-capable. */
  plain(provider: string): boolean {
    return this.deps.runner.providers().find((p) => p.id === provider)?.capabilities.mcp === false;
  }

  /** Detect providers again in the background when the last detection is old (never waits). */
  refreshAvailability(): void {
    this.deps.availability.refresh();
  }

  /**
   * A factory session failed because of its provider (or `model`): new work skips it for a
   * while, or until its login changes after a sign-in failure. With `failedAt`, a failure from
   * before the factory last learned something about the provider (it backed it off, a person
   * asked to check it again, a new login) changes nothing: it was acted on already, or the
   * provider is fixed since.
   */
  providerFailed(
    provider: string,
    cause: ProviderCause,
    failedAt?: string,
    model?: string | null,
  ): void {
    if (failedAt && this.deps.availability.changedSince(provider, failedAt)) return;
    this.deps.availability.markFailed(provider, cause.reason, cause.until, cause.signin, model);
  }

  /**
   * A person asks the factory to check now: providers backed off after a sign-in failure are
   * tried again (they may have just signed in), and providers are detected again in the
   * background.
   */
  recheckProviders(): void {
    this.deps.availability.recheck();
  }

  /** Stop one session; failures are only logged. */
  async stop(sessionId: string): Promise<void> {
    try {
      await this.deps.sessions.stop(sessionId);
    } catch (error) {
      this.deps.log?.(`factory: stop ${sessionId}: ${errorMessage(error)}`);
    }
  }

  /**
   * A long-lived session the scout uses round after round, if it can take another message:
   * it exists, isn't archived and didn't fail.
   */
  reusable(
    sessionId: string | null | undefined,
    projectId: string,
    workKey: string,
  ): Session | undefined {
    if (!sessionId) return undefined;
    const s = this.deps.repo.find(sessionId)?.session;
    if (
      !s ||
      s.status === "failed" ||
      s.archivedAt ||
      !isFactorySession(s) ||
      s.projectId !== projectId ||
      s.workKey !== workKey ||
      s.workspace?.releasing ||
      s.worktreeRemovedAt ||
      s.boxIdentity === "subscription" ||
      this.deps.remoteReady?.(s.provider, projectId) === false
    )
      return undefined;
    return s;
  }

  /**
   * Start the dark factory's scout with its first round's brief, on `agent`'s provider and model
   * (`scoutProvider`/`scoutModel`, `agent-choice.ts`; `auto`: the project's or role's default).
   */
  startScout(projectId: string, text: string, agent: AgentChoice): Promise<StartSessionResponse> {
    return this.start({
      projectId,
      ...this.on(agent),
      purpose: "Factory scout: review the app against the vision and file the work",
      workKey: SCOUT_WORK_KEY,
      scope: { area: "factory-scout" },
      title: "Factory scout",
      input: brief(text),
    });
  }

  /** Start one of the scout's area reviewers (long-lived, one per review area), as the scout. */
  startLens(
    projectId: string,
    area: DiscoveryArea,
    text: string,
    agent: AgentChoice,
  ): Promise<StartSessionResponse> {
    const name = area.replace("_", " ");
    return this.start({
      projectId,
      ...this.on(agent),
      purpose: `Factory area reviewer: review ${name}`,
      workKey: `${LENS_WORK_KEY_PREFIX}${area}`,
      scope: { area: `factory-lens-${area}` },
      title: `Factory area reviewer: ${name}`,
      input: brief(text),
    });
  }

  /** Start a builder on `agent`'s provider, model and effort (`agent-choice.ts`). */
  startBuilder(
    item: FactoryItem,
    vision: string,
    agent: AgentChoice,
    /** The project's lessons for its brief (`lessons.ts`). */
    lessons: BriefLessons = NO_LESSONS,
  ): Promise<StartSessionResponse> {
    const step = item.type ? ` (${item.type})` : "";
    return this.start({
      projectId: item.projectId,
      ...this.on(agent),
      purpose: `Factory${step}: ${item.title}`.slice(0, 300),
      workKey: item.workKey,
      title: item.title.slice(0, 200),
      issue: item.issue ?? undefined,
      input: brief(builderPrompt(item, vision, lessons, this.plain(agent.provider))),
    });
  }

  /**
   * Start the reviewer: in a new worktree on the PR's head, fetched from origin by CodeDen
   * before the session starts, when `pr` is given (a revert PR opened through the API, or an
   * earlier reviewer's environment in the builder's worktree couldn't verify the change);
   * otherwise offline in the builder's worktree when there is one.
   */
  startReviewer(
    item: FactoryItem,
    vision: string,
    reviewer: StartOn,
    note: string | null,
    /** The PR's head to review in a fresh worktree; null to use the builder's worktree. */
    pr: { headBranch: string; headSha?: string | null; baseBranch: string } | null,
    autoMerge: boolean,
    /** A brief of its own instead of the whole review (a conflict resolution's re-check). */
    text?: string,
    /** The project's lessons for the whole review's brief (`lessons.ts`). */
    lessons: BriefLessons = NO_LESSONS,
  ): Promise<StartSessionResponse> {
    const builder = item.builderSessionId
      ? this.deps.repo.find(item.builderSessionId)?.session
      : undefined;
    // A worktree cleanup removed is no place to review: the PR's head is fetched instead.
    const worktree = builder && !builder.worktreeRemovedAt ? builder.worktreePath : null;
    let workspace: StartSessionRequest["workspace"] = { mode: "worktree" };
    let localBase: string | null = null;
    if (pr) {
      // A branch of its own each time (#650): an earlier reviewer's worktree may still have the
      // last one checked out, and every review starts fresh from the PR's current head.
      const label = item.pr?.number ?? item.id.slice(0, 8);
      workspace = {
        mode: "worktree",
        branch: `codeden/review-${label}-${item.id.slice(0, 4)}-${randomUUID().slice(0, 6)}`,
        baseRef:
          pr.headSha && /^[0-9a-f]{40,64}$/.test(pr.headSha)
            ? pr.headSha
            : `origin/${pr.headBranch}`,
        fetch: true,
      };
      localBase = `origin/${pr.baseBranch}`;
    } else if (worktree) {
      workspace = { mode: "existing", path: worktree };
      localBase = builder?.baseBranch ?? "main";
    }
    return this.start({
      projectId: item.projectId,
      ...this.on(reviewer),
      purpose: `Factory review: ${item.title}`.slice(0, 300),
      workKey: `${REVIEW_WORK_KEY_PREFIX}${item.pr?.number ?? item.id}`,
      title: `Review: ${item.title}`.slice(0, 200),
      issue: item.issue ?? undefined,
      workspace,
      input: brief(
        text ??
          reviewerPrompt(
            item,
            vision,
            note,
            localBase,
            autoMerge,
            lessons,
            this.plain(reviewer.provider),
          ),
      ),
    });
  }

  /**
   * Start an integrator: a fresh session on a factory PR's head branch (fetched by CodeDen) that
   * resolves its merge conflicts because the session that wrote it is gone. Its worktree's
   * branch is the PR's, so `create_pull_request` updates the same pull request. It runs on
   * `agent`'s provider and model (chosen as the item's builder is, with fallback, `rebase.ts`).
   */
  startIntegrator(
    item: FactoryItem,
    pr: { number: number; headBranch: string },
    text: string,
    agent: AgentChoice,
  ): Promise<StartSessionResponse> {
    return this.start({
      projectId: item.projectId,
      ...this.on(agent),
      purpose: `Factory integration: resolve the conflicts of #${pr.number}`,
      workKey: `factory:integrate:${pr.number}`,
      title: `Integrate #${pr.number}: ${item.title}`.slice(0, 200),
      issue: item.issue ?? undefined,
      workspace: {
        mode: "worktree",
        branch: pr.headBranch,
        baseRef: `origin/${pr.headBranch}`,
        fetch: true,
      },
      input: brief(text),
    });
  }

  /**
   * Start the agent writing an automatic revert, on `agent`'s provider and model (chosen as a
   * bug's builder is, with fallback, `revert-start.ts`).
   */
  startRevert(
    projectId: string,
    merge: { sha: string; prNumber: number; title: string },
    agent: AgentChoice,
  ): Promise<StartSessionResponse> {
    return this.start({
      projectId,
      ...this.on(agent),
      purpose: `Factory: revert #${merge.prNumber} after a CI regression`,
      workKey: `factory:revert:${merge.sha.slice(0, 7)}`,
      title: `Revert #${merge.prNumber}`,
      input: brief(revertPrompt(merge)),
    });
  }

  /** Live, best-effort guidance. SessionService.steer checks that the provider
   * supports steering and the turn is still active. It never queues a follow-up. */
  async steerMerge(sessionId: string, number: number): Promise<boolean> {
    try {
      await this.deps.sessions.steer(
        sessionId,
        brief(
          this.said(
            sessionId,
            `PR #${number} merged while you worked and may overlap your edits. At the next safe point before opening your PR, fetch the latest default branch and compare the overlapping changes. Preserve your work and theirs. Integrate only if necessary, then rerun affected tests. Never discard edits or force-push.`,
          ),
        ),
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Send a follow-up to a session (queued behind a running turn). */
  async message(sessionId: string, text: string): Promise<void> {
    this.assertRunning(sessionId);
    const input = brief(this.said(sessionId, text));
    await this.deps.sessions.send(sessionId, { input, whenBusy: "queue" }, "factory");
  }

  /** A message as it reads in the session's project (`prompts-local.ts`). */
  private said(sessionId: string, text: string): string {
    const projectId = this.deps.repo.find(sessionId)?.session.projectId;
    return projectId && this.deps.isLocal?.(projectId) ? localBrief(text) : text;
  }

  /** A message wakes a session, also one that was just stopped: not while the factory is stopped. */
  private assertRunning(sessionId: string): void {
    const projectId = this.deps.repo.find(sessionId)?.session.projectId;
    if (projectId && this.deps.mayStart?.(projectId, null) === false)
      throw new ServiceError(409, "factory_stopped", "The factory was stopped");
  }

  /**
   * Compact a session's conversation now ("Compact now", `SessionService.compact`), so the next
   * message queues behind the compaction. False when it can't now (a provider that can't compact
   * on demand, a turn running, the runner away); never throws.
   */
  async compact(sessionId: string): Promise<boolean> {
    try {
      await this.deps.sessions.compact(sessionId);
      return true;
    } catch (error) {
      // A provider that can't compact on demand is no news: its own compaction still runs.
      if (!(error instanceof ServiceError && error.code === "unsupported")) {
        this.deps.log?.(`factory: compact ${sessionId}: ${errorMessage(error)}`);
      }
      return false;
    }
  }

  /**
   * Withdraw the factory's messages still waiting in a session's queue (a rebase or revise
   * request for a PR that merged or closed meanwhile). Returns how many were withdrawn; never
   * throws.
   */
  withdrawQueued(sessionId: string): number {
    try {
      return this.deps.sessions.dropQueued(sessionId, "factory");
    } catch (error) {
      this.deps.log?.(`factory: withdraw queued ${sessionId}: ${errorMessage(error)}`);
      return 0;
    }
  }

  /**
   * Whether a message to the session waits in its queue or is on its way to the runner: the
   * session hasn't started that turn yet, though it may look idle (a compaction just ended).
   */
  hasPendingMessage(sessionId: string): boolean {
    return this.deps.sessions.hasOutbox(sessionId) || this.deps.sessions.isDelivering(sessionId);
  }

  /**
   * Start a turn with this message now, or not at all: it is never queued, so a turn the
   * factory admitted under its agent limit can't start later, past that limit. Throws when a
   * turn is running or the runner can't take it (away, timed out). For a session that is not
   * busy (the queue is only used for one that hasn't started yet).
   */
  async startTurn(sessionId: string, text: string): Promise<void> {
    this.assertRunning(sessionId);
    const res = await this.deps.sessions.send(
      sessionId,
      { input: brief(this.said(sessionId, text)), whenBusy: "reject" },
      "factory",
    );
    if (res.status !== "sent") throw new Error(`The message was ${res.status}, not sent`);
  }

  /** The project's factory sessions that haven't ended, whether or not they are at work. */
  unended(projectId: string): string[] {
    return this.deps.repo.unended(projectId).flatMap((s) => (isFactorySession(s) ? [s.id] : []));
  }

  /** Of these sessions, the ones whose agent is at work. */
  atWork(sessionIds: readonly string[]): string[] {
    return sessionIds.filter((id) => {
      const session = this.deps.repo.find(id)?.session;
      return session !== undefined && isBusy(session);
    });
  }

  /**
   * Stop these sessions (kill switch), all at the same time, and be sure of it: one that doesn't
   * stop is ended by force. `byForce`: at once by force, for those that were asked before.
   * `onGone` hears of each as soon as its agent is gone. Returns which are; the agents of the
   * others may still run.
   */
  async stopAll(
    sessionIds: readonly string[],
    opts: { byForce?: boolean; onGone?: (sessionId: string) => void } = {},
  ): Promise<{ stopped: string[]; left: string[] }> {
    const tries = opts.byForce ? STOP_TRIES.slice(-1) : STOP_TRIES;
    const gone = await Promise.all(
      sessionIds.map(async (id) => {
        const isGone = await this.stopSurely(id, tries);
        if (isGone) opts.onGone?.(id);
        return isGone;
      }),
    );
    return {
      stopped: sessionIds.filter((_, i) => gone[i]),
      left: sessionIds.filter((_, i) => !gone[i]),
    };
  }

  private async stopSurely(id: string, tries: typeof STOP_TRIES): Promise<boolean> {
    // Deleted meanwhile, which ended it.
    if (!this.deps.repo.find(id)) return true;
    for (const opts of tries) {
      try {
        await this.deps.sessions.stop(id, { sure: true, ...opts });
        return true;
      } catch (error) {
        this.deps.log?.(`factory: stop ${id}: ${errorMessage(error)}`);
      }
    }
    return false;
  }

  /**
   * Stop the scout and its area reviewers (a drain begins: they only find new work). Returns
   * the stopped ids.
   */
  async stopScouts(projectId: string): Promise<string[]> {
    const scouts = this.list(projectId).filter(
      (s) =>
        !ENDED_STATUSES.has(s.status) &&
        (s.workKey === SCOUT_WORK_KEY || s.workKey.startsWith(LENS_WORK_KEY_PREFIX)),
    );
    return (await this.stopAll(scouts.map((s) => s.id))).stopped;
  }

  /**
   * Factory sessions work on branches of their own, so they ask for a worktree unless they name
   * another workspace: in a project folder that isn't a git repository they are refused
   * (`not_a_repo`), never run in the folder in place.
   */
  private async start(req: StartSessionRequestInit): Promise<StartSessionResponse> {
    // A tick under way when the factory is stopped starts nobody any more.
    if (req.projectId && this.deps.mayStart?.(req.projectId, req.workKey ?? null) === false)
      return { status: "skipped" };
    return this.deps.sessions.start(
      StartSessionRequest.parse({
        role: "agent",
        startedBy: FACTORY_STARTER,
        workspace: { mode: "worktree" },
        ...(req.projectId && this.deps.isLocal?.(req.projectId) ? here(req) : req),
      }),
    );
  }
}
