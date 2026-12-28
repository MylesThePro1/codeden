import {
  type AgentEventOf,
  agentEventToNewEvent,
  type ErrorInfo,
  type InboxItem,
  isFactorySession,
  MODEL_RETIRED_CODE,
  MODEL_RETIRED_SKIP_MS,
  PROVIDER_SWITCH_CODE,
  type ProviderId,
  type ProviderSwitchData,
  projectBlocksTraining,
  type QueuedMessage,
  type RawEventEnvelope,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { SettingsStore } from "../../settings-store";
import { errorMessage } from "../errors";
import type { InboxService } from "../inbox-service";
import { projectDefaultProvider } from "../projects/project-config";
import type { ProjectService } from "../projects/project-service";
import { effortFor, findModel } from "../providers/model-choice";
import type { RunnerPort } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import type { SessionService } from "../sessions/session-service";
import {
  HEALTH_DWELL_MS,
  HEALTH_MAX_PROBES_PER_TICK,
  HEALTH_PROBE_INTERVAL_MS,
  type ModelHealth,
} from "./model-health";
import {
  afterLimit,
  earliestLimit,
  type ModelTarget,
  pickTarget,
  type RoleFallback,
  roleName,
  sameTarget,
  switchText,
  targetKey,
  targetName,
} from "./role-fallback";
import type { ReplaceReason, RoleSessions } from "./role-sessions";

export interface RoleLimitSwitchDeps {
  store: Pick<EventStore, "append">;
  repo: Pick<
    SessionRepo,
    "find" | "setStartMeta" | "update" | "rootItems" | "list" | "rootTurnIds"
  >;
  roles: Pick<RoleSessions, "fallBack">;
  inbox: Pick<InboxService, "put" | "list" | "close">;
  projects: Pick<ProjectService, "get">;
  settings: Pick<SettingsStore, "get">;
  /** The home runner: only a provider it loaded can take a role over. */
  runner: Pick<RunnerPort, "providers">;
  /**
   * Sending a message again on the same session, changing its model in place, and (for an
   * agent session moving to another provider) handing it off and retiring the source.
   */
  sessions: Pick<
    SessionService,
    "update" | "adoptQueued" | "handoff" | "stopKeepingQueue" | "restoreQueued" | "stop"
  >;
  /**
   * Ids of the providers that can run new work now (installed and signed in). Without it, or
   * when it fails, every loaded provider counts as ready.
   */
  ready?: () => Promise<string[]>;
  /**
   * The global per-model health registry (#80). Without it this switcher behaves exactly as
   * before #80: per-session limits only, and a role back up when its limit resets.
   */
  health?: ModelHealth;
  /**
   * A cheap health probe of one target (never a real turn): resolves true only when the model
   * answered, false when it did not, and undefined when it cannot be probed at all (its
   * provider reports no `healthProbe` capability) — then nothing is recorded, so a model is
   * never benched longer by non-attempts. Wired in `container.ts`.
   */
  probe?: (target: ModelTarget) => Promise<boolean | undefined>;
  /** The user's IANA timezone, for the reset time in the notice. */
  timezone: () => string;
  /** Enter the Limited state when no model and no reset time are available. */
  enterLimited?: (
    sessionId: string,
    entry: { turnId: string; error: ErrorInfo; cause: "no_reset"; retries: number },
  ) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  log?: (message: string) => void;
}

type Sent = Pick<QueuedMessage, "input" | "from">;
type TurnRef = { threadId: string; turnId: string };

/** Bounded retries on a dead model endpoint before the work switches to another model (#39). */
export const ENDPOINT_RETRIES = 2;
export const ENDPOINT_RETRY_DELAY_MS = 10_000;

const EMPTY_META = {
  workspaceMode: "repo_root" as const,
  workspaceFallback: null,
  forced: null,
  queuedBehind: [],
};

/** The inbox item about a role's provider switch: one per role, replaced by its next switch. */
export function switchInboxId(role: Session["role"], projectId: string | null): string {
  return role === "pm"
    ? `inbox:provider-switch:pm:${projectId}`
    : "inbox:provider-switch:orchestrator";
}

/** A failure that moves a session off its model. */
interface Hit {
  retryAt: string | null;
  error?: ErrorInfo;
  at: TurnRef;
  /** The model's endpoint was down, or gone: not a usage limit. */
  endpoint?: boolean;
  /** Its service retired the model, so it was never retried. */
  retired?: boolean;
}

/** Why the work moved (or had to wait), as the switch notice's data. */
function switchCause(
  hit: Pick<Hit, "endpoint" | "retired"> | undefined,
  limit: "usage_limit" | "no_fallback" = "usage_limit",
): Pick<ProviderSwitchData, "reason" | "attempt" | "maxAttempts"> {
  if (hit?.retired) return { reason: "model_retired" };
  if (hit?.endpoint)
    return {
      reason: "endpoint_unavailable",
      attempt: ENDPOINT_RETRIES,
      maxAttempts: ENDPOINT_RETRIES,
    };
  return { reason: limit };
}

/**
 * "Switch provider automatically when a limit is hit" (§8.1, `settings.providers
 * .autoSwitchOnLimit`, on by default). When the root turn of the orchestrator's, a PM's or an
 * agent session fails as `usage_limit`, the target that hit it (provider and model) is marked
 * limited and the work moves to the next model of the role's ordered list
 * (`settings.providers.<role>.models`), then to the provider's other models and, for a role, to
 * other providers. A move to another model of the same provider changes the session in place
 * (its history, branch and task stay); a move to another provider replaces the role session
 * (`RoleSessions.fallBack`). The failed turn's message is sent again on the new target.
 *
 * Every model limited: the message is kept and tried again when the earliest limit resets
 * (the notice says when). A sign-in error or a broken prompt never causes a switch: only a
 * usage limit, an endpoint that stays down or a retired model does. An agent session moves to
 * another provider by handoff (§9): a new session there with its branch, checkpoint and a brief
 * of its work, the failed message sent again after the brief, and the source archived. Factory
 * sessions are left to the factory, which backs the model off and starts the work again on the
 * next one (§10.1).
 */
export class RoleLimitSwitch {
  /** The last message sent to each role session, to send again if its turn hits a limit. */
  private readonly lastSent = new Map<string, Sent>();
  /** Notices for a new role session, shown in its first turn. */
  private readonly pending = new Map<string, { data: ProviderSwitchData; message: string }>();
  /** The failure a switch under way acts on, by the session that hit it. */
  private readonly hits = new Map<string, Hit>();
  /** Messages waiting for every model's limit to reset, by session. */
  private readonly waiting = new Map<
    string,
    {
      timer: unknown;
      first: Sent | undefined;
      at: string | null;
      endpoint?: boolean;
      retired?: boolean;
      turn?: TurnRef;
    }
  >();
  /** Consecutive dead-endpoint failures per session, reset when a turn works or we switch. */
  private readonly endpointAttempts = new Map<string, number>();
  /** The bounded endpoint retry waiting on each session, so a new turn cancels it. */
  private readonly endpointTimers = new Map<string, unknown>();
  /** The turn that a retry sent, so its start doesn't erase the attempt count. */
  private readonly endpointRetryFiring = new Set<string>();
  /** The probe loop's timer (#80) and the targets with a probe in flight (single-flight). */
  private probeTimer: unknown = null;
  private readonly probing = new Set<string>();
  private work: Promise<void> = Promise.resolve();
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: RoleLimitSwitchDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  }

  /** A message is on its way to a session (before the digest is added to it). */
  sending(session: Session, input: UserInput, from: QueuedMessage["from"]): void {
    // A factory session's own loop sends its work again (or not): never recorded here.
    if (!isFactorySession(session)) this.lastSent.set(session.id, { input, from });
    this.noteSessionTarget(session);
    this.cancelWaiting(session.id);
    // A real message starts a turn of its own: no endpoint retry still waits to send one.
    this.cancelEndpointTimer(session.id);
  }

  /** Last provider+model seen per session, to spot a person's own model change (#112 review). */
  private readonly seenTargets = new Map<string, string>();

  /**
   * Note the session's current target; when provider or model changed since last seen, restart
   * the switch-up dwell (`modelSince`). A person's deliberate choice of a lower model is then
   * not overridden moments later by a probe recovery. Auto-switches stamp the same time, so
   * their own `session.updated` events are harmless. First sight only seeds the map.
   */
  private noteSessionTarget(session: Session): void {
    const key = `${session.provider}::${session.model ?? ""}`;
    const prev = this.seenTargets.get(session.id);
    this.seenTargets.set(session.id, key);
    if (prev === undefined || prev === key || session.archivedAt) return;
    this.stampModelSince(session.id, this.deps.now?.() ?? Date.now());
  }

  onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId) continue;
      if (e.type === "session.updated") {
        const { session } = e.payload as { session: Session };
        this.noteSessionTarget(session);
        // `failed` is the state the failed turn itself leaves a role in: only a stop (or an
        // archive) invalidates a pending endpoint retry.
        if (session.archivedAt || ["stopped", "completed"].includes(session.status))
          this.clearEndpoint(e.sessionId);
        // A stopped (or completed/archived) session must not be woken by a pending all-limited
        // wait: cancel it so a stopped session stays stopped (#502).
        if (session.archivedAt || ["stopped", "completed"].includes(session.status))
          this.cancelWaiting(e.sessionId);
        continue;
      }
      if (e.type === "agent.turn.started") {
        const event = e.payload as AgentEventOf<"turn.started">;
        const root = this.deps.repo.find(e.sessionId)?.session.rootThreadId;
        if (root && root !== event.threadId) continue;
        if (this.endpointRetryFiring.has(e.sessionId)) {
          // This is the turn a bounded retry sent: keep the attempt count.
          this.endpointRetryFiring.delete(e.sessionId);
        } else {
          // A new message is running: no endpoint retry still waits to send it again.
          this.clearEndpoint(e.sessionId);
        }
        const waiting = this.pending.get(e.sessionId);
        if (!waiting) continue;
        this.pending.delete(e.sessionId);
        this.notice(e.sessionId, event, waiting.data, waiting.message);
      } else if (e.type === "agent.turn.completed") {
        // The model worked: forget the endpoint failures that led to the retries. A
        // subagent's turn says nothing about the root turn's model.
        const completed = e.payload as AgentEventOf<"turn.completed">;
        const found = this.deps.repo.find(e.sessionId);
        const root = found?.session.rootThreadId;
        if (!root || root === completed.threadId) {
          this.clearEndpoint(e.sessionId);
          this.endpointRetryFiring.delete(e.sessionId);
          // The model that ran this turn works (#80): its failure streak ends here, not at
          // a probe. Then this turn boundary is the moment for a deferred switch back up.
          if (found) {
            this.deps.health?.recordSuccess({
              provider: found.session.provider,
              model: found.session.model,
            });
            const at = { threadId: completed.threadId, turnId: completed.turnId };
            const sessionId = e.sessionId;
            this.work = this.work
              .then(() => this.maybeSwitchUp(sessionId, at))
              .catch((error) => this.deps.log?.(`model health switch-up: ${errorMessage(error)}`));
          }
        }
      } else if (e.type === "agent.turn.failed") {
        const event = e.payload as AgentEventOf<"turn.failed">;
        const session = this.deps.repo.find(e.sessionId)?.session;
        if (!session || session.archivedAt) continue;
        // The factory moves its own sessions (per-model back-offs, a fresh start on the next
        // model or provider); this switch is for the roles and people's agent sessions.
        if (isFactorySession(session)) continue;
        if (session.rootThreadId && session.rootThreadId !== event.threadId) continue;
        const kind = event.error.kind;
        if (kind !== "usage_limit" && kind !== "endpoint_unavailable") {
          this.clearEndpoint(session.id);
          continue;
        }
        if (!this.deps.settings.get().providers.autoSwitchOnLimit) continue;
        // The first message of a session is sent at start, not through `sending()`: read it
        // from the failed turn's transcript so a retry (and a switch) can send it again.
        if (!this.lastSent.has(session.id)) {
          const [item] = this.deps.repo.rootItems(session, ["user_message"], 1);
          if (item?.kind === "user_message")
            this.lastSent.set(session.id, {
              input: item.input,
              from: item.input.from ?? "user",
            });
        }
        const retired = event.error.code === MODEL_RETIRED_CODE;
        if (retired) {
          // Gone for good: no retry on it, straight to the next model.
          this.clearEndpoint(session.id);
          this.endpointRetryFiring.delete(session.id);
        } else if (kind === "endpoint_unavailable") {
          const attempt = (this.endpointAttempts.get(session.id) ?? 0) + 1;
          this.endpointAttempts.set(session.id, attempt);
          // Suspect, not yet benched (#80): only the failure that switches benches it. A
          // transient or auth failure never reaches here, and a turn-limit wait (#3) is
          // not a failed turn at all, so neither is ever read as ill health.
          this.deps.health?.recordFailure(
            { provider: session.provider, model: session.model },
            { bench: false, reason: "endpoint unavailable" },
          );
          if (attempt <= ENDPOINT_RETRIES) {
            this.retryEndpoint(
              session,
              {
                threadId: event.threadId,
                turnId: event.turnId,
              },
              attempt,
            );
            continue;
          }
          this.clearEndpoint(session.id);
          this.endpointRetryFiring.delete(session.id);
        }
        this.hits.set(session.id, {
          retryAt: event.error.retryAt ?? null,
          error: event.error,
          at: { threadId: event.threadId, turnId: event.turnId },
          ...(kind === "endpoint_unavailable" ? { endpoint: true } : {}),
          ...(retired ? { retired } : {}),
        });
        this.work = this.work
          .then(() => this.switch(session.id))
          .catch((error) => this.deps.log?.(`provider switch: ${errorMessage(error)}`))
          .finally(() => this.hits.delete(session.id));
      }
    }
  }

  /** Resolves once the switches started so far are done (tests). */
  idle(): Promise<void> {
    return this.work;
  }

  dispose(): void {
    for (const entry of this.waiting.values()) this.clearTimer(entry.timer);
    this.waiting.clear();
    for (const timer of this.endpointTimers.values()) this.clearTimer(timer);
    this.endpointTimers.clear();
    if (this.probeTimer !== null) this.clearTimer(this.probeTimer);
    this.probeTimer = null;
  }

  /**
   * Start the health probe loop (#80): wakes every `HEALTH_PROBE_INTERVAL_MS`, probes due
   * benched models single-flight (at most `HEALTH_MAX_PROBES_PER_TICK`), and after a probe
   * answers, switches idle sessions back up at a turn boundary. No-op without a health
   * registry and probe, or while `autoHealthSwitch` is off.
   */
  startHealth(): void {
    // Schedule even while the setting is off: the tick re-arms itself and only probes while
    // on, so turning `autoHealthSwitch` back on resumes probing without a new failure.
    if (this.deps.health && this.deps.probe && this.probeTimer === null) {
      this.probeTimer = this.setTimer(() => void this.healthTick(), HEALTH_PROBE_INTERVAL_MS);
    }
  }

  /** Whether health probing and switching-up are on (registry, probe and the setting). */
  private healthEnabled(): boolean {
    return (
      !!this.deps.health &&
      !!this.deps.probe &&
      this.deps.settings.get().providers.autoHealthSwitch !== false
    );
  }

  private ensureProbeTimer(): void {
    if (!this.healthEnabled() || this.probeTimer !== null) return;
    this.probeTimer = this.setTimer(() => void this.healthTick(), HEALTH_PROBE_INTERVAL_MS);
  }

  /** One probe round: due benches only, bounded, then back-up evaluation for the recovered. */
  private healthTick(): void {
    this.probeTimer = null;
    // Re-arm first, even while switched off, so toggling back on resumes the loop.
    this.probeTimer = this.setTimer(() => void this.healthTick(), HEALTH_PROBE_INTERVAL_MS);
    if (!this.healthEnabled()) return;
    const health = this.deps.health as ModelHealth;
    const probe = this.deps.probe as NonNullable<RoleLimitSwitchDeps["probe"]>;
    const now = this.deps.now?.() ?? Date.now();
    const due = health.dueForProbe(now).filter((record) => !this.probing.has(targetKey(record)));
    if (due.length === 0) return;
    this.work = this.work
      .then(async () => {
        let recovered = false;
        // The budget counts *recorded* probes only: an unprobeable record (undefined) is
        // skipped past within the tick, so oldest-first unprobeable benches can never
        // permanently occupy the budget slots and starve later targets (#158 recheck).
        let attempted = 0;
        for (const record of due) {
          if (attempted >= HEALTH_MAX_PROBES_PER_TICK) break;
          const target: ModelTarget = { provider: record.provider, model: record.model };
          const key = targetKey(target);
          if (this.probing.has(key)) continue;
          this.probing.add(key);
          let ok: boolean | undefined;
          try {
            ok = await probe(target);
          } catch {
            ok = false;
          } finally {
            this.probing.delete(key);
          }
          // Undefined: the provider cannot be probed at all — record nothing (and spend no
          // budget), so the bench neither extends nor clears on non-attempts.
          if (ok === undefined) continue;
          attempted += 1;
          health.recordProbe(target, ok);
          recovered ||= ok;
        }
        if (recovered) await this.evaluateAllUp();
      })
      .catch((error) => this.deps.log?.(`model health probe: ${errorMessage(error)}`));
  }

  /** After probes recovered a model, offer every idle session its switch back up. */
  private async evaluateAllUp(): Promise<void> {
    for (const session of this.deps.repo.list?.({}) ?? []) {
      await this.maybeSwitchUp(session.id);
    }
  }

  /** Cancel a dead-endpoint retry: a turn is under way again or the model was switched. */
  private clearEndpoint(sessionId: string): void {
    const timer = this.endpointTimers.get(sessionId);
    if (timer !== undefined) this.clearTimer(timer);
    this.endpointTimers.delete(sessionId);
    this.endpointAttempts.delete(sessionId);
  }

  /**
   * A model endpoint is down: tell the user which full model id failed and which retry this
   * is, then send the failed message again after a short wait. Only a bounded number of
   * retries happen on the same model; after that `switch` moves the work (§8.1, #39).
   */
  private retryEndpoint(session: Session, at: TurnRef, attempt: number): void {
    const from: ModelTarget = { provider: session.provider, model: session.model };
    const data: ProviderSwitchData = {
      reason: "endpoint_retry",
      from: from.provider,
      fromModel: from.model,
      to: null,
      toModel: null,
      retryAt: new Date((this.deps.now?.() ?? Date.now()) + ENDPOINT_RETRY_DELAY_MS).toISOString(),
      attempt,
      maxAttempts: ENDPOINT_RETRIES,
    };
    this.notice(session.id, at, data, this.text(data));
    this.cancelEndpointTimer(session.id);
    const timer = this.setTimer(() => {
      this.endpointTimers.delete(session.id);
      // Stopped or archived while waiting: the retry must not put the message back in a
      // queue a later turn would flush.
      const current = this.deps.repo.find(session.id)?.session;
      if (!current || current.archivedAt || ["stopped", "completed"].includes(current.status)) {
        this.clearEndpoint(session.id);
        return;
      }
      const first = this.lastSent.get(session.id);
      if (first) {
        this.endpointRetryFiring.add(session.id);
        this.deps.sessions.adoptQueued(session.id, [first]);
      }
    }, ENDPOINT_RETRY_DELAY_MS);
    this.endpointTimers.set(session.id, timer);
  }

  private cancelEndpointTimer(sessionId: string): void {
    const timer = this.endpointTimers.get(sessionId);
    if (timer !== undefined) this.clearTimer(timer);
    this.endpointTimers.delete(sessionId);
  }

  /** Whether the session's project blocks models that may train (#10); a missing project does not. */
  private blocksTraining(session: Session): boolean {
    if (!session.projectId) return false;
    try {
      return projectBlocksTraining(this.deps.projects.get(session.projectId));
    } catch {
      return false;
    }
  }

  /** The ordered targets a role may run on: its default, its list, then its project's default. */
  private chain(session: Session): ModelTarget[] {
    const settings = this.deps.settings.get().providers;
    const defaults = settings[session.role];
    const project = session.projectId ? this.deps.projects.get(session.projectId) : null;
    const list: ModelTarget[] = [];
    const push = (target: ModelTarget) => {
      if (!list.some((t) => sameTarget(t, target))) list.push(target);
    };
    if (defaults.provider !== "auto")
      push({ provider: defaults.provider, model: defaults.model, effort: defaults.effort });
    // A project's own list replaces the role's for its sessions.
    const projectList = project ? settings.projectModels[project.id]?.[session.role] : undefined;
    const models = projectList && projectList.length > 0 ? projectList : defaults.models;
    for (const m of models) push({ provider: m.provider, model: m.model, effort: m.effort });
    const projectDefault = project ? projectDefaultProvider(project) : null;
    if (projectDefault)
      push({
        provider: projectDefault,
        model: project?.defaultModel ?? null,
        effort: project?.defaultEffort ?? null,
      });
    return list;
  }

  /**
   * The targets a session tries next, in order: the role's chain after the current target
   * (same provider first: a model change there keeps the session's history), then every other
   * model of the current provider, then the rest of the chain.
   */
  private preferred(session: Session): ModelTarget[] {
    const current: ModelTarget = { provider: session.provider, model: session.model };
    const chain = this.chain(session);
    const at = chain.findIndex((t) => sameTarget(t, current));
    const ordered = at >= 0 ? [...chain.slice(at + 1), ...chain.slice(0, at)] : chain;
    const provider = this.deps.runner.providers().find((p) => p.id === session.provider);
    const own = (provider?.models ?? []).map((m) => ({ provider: session.provider, model: m.id }));
    const list = [
      ...ordered.filter((t) => t.provider === session.provider),
      ...own,
      ...ordered.filter((t) => t.provider !== session.provider),
    ];
    return list.filter((t, i) => list.findIndex((x) => sameTarget(x, t)) === i);
  }

  private async switch(sessionId: string): Promise<void> {
    const found = this.deps.repo.find(sessionId);
    const session = found?.session;
    const hit = this.hits.get(sessionId);
    if (!session || session.archivedAt || !hit) return;
    const now = this.deps.now?.() ?? Date.now();
    const current: ModelTarget = { provider: session.provider, model: session.model };
    const earlier = found.startMeta?.fallback ?? null;
    const fallback = afterLimit(earlier, current, hit.retryAt, now);
    const goneUntil = hit.retired ? new Date(now + MODEL_RETIRED_SKIP_MS).toISOString() : null;
    if (goneUntil) fallback.limited[targetKey(current)] = goneUntil;
    // Bench the failed target globally (#80): other sessions skip it too, and the probe loop
    // will tell us when it answers again. The per-session limited map above still applies.
    this.deps.health?.recordFailure(current, {
      bench: true,
      retryAt: goneUntil ?? hit.retryAt,
      reason: hit.retired
        ? "retired by its service"
        : hit.endpoint
          ? "endpoint unavailable"
          : "usage limit",
    });
    this.ensureProbeTimer();
    this.noticeRemoved(session, hit.at);
    const providers = this.deps.runner.providers();
    const role = session.role !== "agent";
    const next = pickTarget({
      approvedPaidModels: this.deps.settings.get().providers.approvedPaidModels,
      minContext: this.deps.repo.find(session.id)?.usage?.contextTokens,
      preferred: this.preferred(session),
      providers,
      ready: await this.readyProviders(),
      limited: fallback.limited,
      now,
      readOnly: role,
      blockTrainingModels: this.blocksTraining(session),
      exclude: current,
      benched: this.healthEnabled()
        ? (t) => (this.deps.health as ModelHealth).isBenched(t, now)
        : undefined,
    });
    if (!next) {
      this.allLimited(session, current, fallback, hit);
      return;
    }
    const effort = effortFor(
      providers.find((p) => p.id === next.provider),
      next.model,
      next.effort,
    );
    const first = this.lastSent.get(sessionId);
    if (next.provider === session.provider) {
      await this.deps.sessions.update(session.id, { model: next.model, effort });
      this.deps.repo.setStartMeta(session.id, (meta) => ({
        ...(meta ?? EMPTY_META),
        fallback,
        modelSince: new Date(now).toISOString(),
      }));
      const data: ProviderSwitchData = {
        ...switchCause(hit),
        from: current.provider,
        fromModel: current.model,
        to: next.provider,
        toModel: next.model,
        retryAt: hit.retryAt,
      };
      this.notice(sessionId, hit.at, data, this.text(data));
      if (first) this.deps.sessions.adoptQueued(sessionId, [first]);
      return;
    }
    if (!role) {
      // An agent session on another provider: a handoff (§9), or the wait below.
      const moved = await this.handOff(session, next, effort, fallback, {
        at: hit.at,
        retryAt: hit.retryAt,
        endpoint: hit.endpoint,
        retired: hit.retired,
        // The failed turn's unsent message (`first` above), never a completed one.
        first: first ?? null,
      });
      if (!moved) this.allLimited(session, current, fallback, hit);
      return;
    }
    try {
      const created = await this.deps.roles.fallBack(session, {
        provider: next.provider,
        model: next.model,
        effort,
        fallback,
        first,
      });
      if (created) {
        this.lastSent.delete(sessionId);
        this.stampModelSince(created.id, now);
      }
    } finally {
      this.hits.delete(sessionId);
    }
  }

  /**
   * Switch a session back up (#80): when a higher model in its ordered chain answered a health
   * probe, the session has dwelt on its current model long enough, and every hard gate still
   * passes (data policy, per-model limits, read-only, ready, not benched, never the current
   * target), move at this turn boundary — in place on the same provider, by the role replace
   * step for a role, by handoff for an agent. Only a probe-recovered target qualifies, so a
   * session a person started low is never moved up on a guess. Never while a turn runs.
   */
  private async maybeSwitchUp(sessionId: string, at?: TurnRef): Promise<void> {
    if (!this.healthEnabled()) return;
    const health = this.deps.health as ModelHealth;
    const found = this.deps.repo.find(sessionId);
    const session = found?.session;
    if (!session || session.archivedAt || isFactorySession(session)) return;
    if (session.status !== "idle" && session.status !== "failed") return;
    const now = this.deps.now?.() ?? Date.now();
    const since = found.startMeta?.modelSince ? Date.parse(found.startMeta.modelSince) : NaN;
    if (!Number.isFinite(since)) {
      // First sight (or a restart before stamps existed): the dwell starts now.
      this.stampModelSince(session.id, now);
      return;
    }
    if (now - since < HEALTH_DWELL_MS) return;
    const current: ModelTarget = { provider: session.provider, model: session.model };
    const chain = this.chain(session);
    const index = chain.findIndex((t) => sameTarget(t, current));
    // Latest-probe evidence only: a good probe older than a later failure does not qualify.
    const higher = (index >= 0 ? chain.slice(0, index) : chain).filter((t) =>
      health.probeRecovered(t, now),
    );
    if (higher.length === 0) return;
    // A probe answering is stronger than the placeholder limit an endpoint failure left in
    // the per-session map (an hour with no reset known): drop exactly these targets' entries.
    const limited: Record<string, string> = { ...(found.startMeta?.fallback?.limited ?? {}) };
    for (const t of higher) delete limited[targetKey(t)];
    const providers = this.deps.runner.providers();
    const role = session.role !== "agent";
    const next = pickTarget({
      approvedPaidModels: this.deps.settings.get().providers.approvedPaidModels,
      minContext: this.deps.repo.find(session.id)?.usage?.contextTokens,
      preferred: higher,
      providers,
      ready: await this.readyProviders(),
      limited,
      now,
      readOnly: role,
      blockTrainingModels: this.blocksTraining(session),
      exclude: current,
      benched: (t) => health.isBenched(t, now),
      strictPreferred: true,
    });
    if (!next) return;
    const effort = effortFor(
      providers.find((p) => p.id === next.provider),
      next.model,
      next.effort,
    );
    const earlier = found.startMeta?.fallback ?? null;
    const backHome =
      earlier !== null &&
      earlier.home === next.provider &&
      (earlier.homeModel ?? null) === (next.model ?? null);
    const fallback: RoleFallback = backHome
      ? { home: earlier.home, homeModel: earlier.homeModel ?? null, until: null, limited }
      : earlier
        ? { ...earlier, limited }
        : { home: current.provider, homeModel: current.model, until: null, limited };
    const probeAt = health.get(next)?.lastProbeAt ?? null;
    const turn = at ?? this.latestTurnRef(session);
    const data: ProviderSwitchData = {
      reason: "health_recovered",
      from: current.provider,
      fromModel: current.model,
      to: next.provider,
      toModel: next.model,
      retryAt: probeAt,
    };
    const message = this.text(data);
    // A message waiting for every limit/bench to clear rides along to the recovered model.
    const waiting = this.waiting.get(session.id);
    this.cancelWaiting(session.id);
    if (next.provider === session.provider) {
      await this.deps.sessions.update(session.id, { model: next.model, effort });
      this.deps.repo.setStartMeta(session.id, (meta) => ({
        ...(meta ?? EMPTY_META),
        fallback: backHome ? null : fallback,
        modelSince: new Date(now).toISOString(),
      }));
      if (turn) this.notice(session.id, turn, data, message);
      if (waiting?.first) this.deps.sessions.adoptQueued(session.id, [waiting.first]);
      return;
    }
    if (!role) {
      // A switch up replays nothing but a genuinely waiting message: the last completed
      // message (`lastSent`) is never resent on recovery (#112 review, blocking defect).
      const moved = await this.handOff(session, next, effort, fallback, {
        at: turn,
        retryAt: probeAt,
        health: true,
        first: waiting?.first ?? null,
      });
      if (!moved && waiting?.first) this.deps.sessions.adoptQueued(session.id, [waiting.first]);
      return;
    }
    const created = await this.deps.roles.fallBack(session, {
      provider: next.provider,
      model: next.model,
      effort,
      fallback,
      first: waiting?.first,
      why: "health",
    });
    if (created) {
      this.stampModelSince(created.id, now);
      this.lastSent.delete(session.id);
    } else if (waiting?.first) {
      this.deps.sessions.adoptQueued(session.id, [waiting.first]);
    }
  }

  /** The session's latest root turn, for a switch-up notice when no turn just ended. */
  private latestTurnRef(session: Session): TurnRef | undefined {
    if (!session.rootThreadId) return undefined;
    const turnId = this.deps.repo.rootTurnIds?.(session).at(-1);
    return turnId ? { threadId: session.rootThreadId, turnId } : undefined;
  }

  /** Record when a session landed on its current model (the switch-up dwell starts here). */
  private stampModelSince(sessionId: string, now: number): void {
    this.deps.repo.setStartMeta(sessionId, (meta) => ({
      ...(meta ?? EMPTY_META),
      modelSince: new Date(now).toISOString(),
    }));
  }

  /**
   * Move an agent session to another provider by handoff (§9): a new session there with the
   * source's branch and checkpoint and a brief of its work as its first message, the failed
   * turn's message sent again after the brief, and the source stopped and archived (its
   * queued messages move along). The conversation itself cannot move between providers; the
   * brief carries the task. False when the handoff can't be made (no branch, a non-git
   * project, the target can't take its permissions), so the caller waits instead.
   *
   * `hit.first` is the message to send again on the successor, decided by the caller: the
   * failed turn's message for a switch down, a waiting message for a switch up, or null for
   * a switch up with nothing pending — never the last *completed* message. Absent (the down
   * path's legacy read of `lastSent`) is the failed message `switch` just acted on.
   */
  private async handOff(
    session: Session,
    next: ModelTarget,
    effort: ReturnType<typeof effortFor>,
    fallback: ReturnType<typeof afterLimit>,
    hit: {
      at?: TurnRef;
      retryAt: string | null;
      endpoint?: boolean;
      retired?: boolean;
      health?: boolean;
      first?: Sent | null;
    },
  ): Promise<boolean> {
    const first = hit.first === undefined ? this.lastSent.get(session.id) : hit.first;
    const from: ModelTarget = { provider: session.provider, model: session.model };
    let created: string;
    try {
      const res = await this.deps.sessions.handoff(session.id, {
        provider: next.provider as ProviderId,
        model: next.model,
        effort,
        note: hit.health
          ? `CodeDen moved this session from ${from.provider}/${from.model ?? ""} back up to ${next.provider}/${next.model ?? ""} because that model answered a health probe again after being benched for failing. Carry on with the work.`
          : `CodeDen moved this session from ${from.provider}/${from.model ?? ""} to ${next.provider}/${next.model ?? ""} because the first model ${hit.retired ? "was retired by its service" : hit.endpoint ? "kept returning an unavailable endpoint" : "hit its usage limit"}. The message that failed there is sent again after this brief: carry on with it.`,
      });
      created = res.sessionId;
    } catch (error) {
      this.deps.log?.(`provider switch: handoff of ${session.id}: ${errorMessage(error)}`);
      return false;
    }
    let queued: QueuedMessage[] = [];
    try {
      queued = await this.deps.sessions.stopKeepingQueue(session.id);
    } catch (error) {
      // The source kept its queue (stopKeepingQueue restored it): the transfer failed, so
      // stop the successor and report no move instead of archiving the source and stranding
      // its messages.
      this.deps.log?.(`provider switch: stopping ${session.id}: ${errorMessage(error)}`);
      await this.deps.sessions.stop(created).catch(() => undefined);
      return false;
    }
    this.deps.repo.update(session.id, (s) =>
      s.archivedAt
        ? s
        : { ...s, archivedAt: new Date(this.deps.now?.() ?? Date.now()).toISOString() },
    );
    // Its open failed runs are dismissed: their Retry would message the archived source
    // next to the session that took the work over (as `RoleSessions.retire` does).
    for (const item of this.deps.inbox.list({ sessionId: session.id })) {
      if (item.kind !== "run_failed" || item.status !== "open") continue;
      this.deps.inbox.close(item, "dismissed", { reason: "moved to another provider" });
    }
    this.deps.repo.setStartMeta(created, (meta) => ({
      ...(meta ?? EMPTY_META),
      fallback,
      modelSince: new Date(this.deps.now?.() ?? Date.now()).toISOString(),
    }));
    const data: ProviderSwitchData = {
      ...(hit.health ? { reason: "health_recovered" as const } : switchCause(hit)),
      from: from.provider,
      fromModel: from.model,
      to: next.provider,
      toModel: next.model,
      retryAt: hit.retryAt,
    };
    const message = this.text(data);
    if (hit.at) this.notice(session.id, hit.at, data, message);
    this.pending.set(created, { data, message });
    this.lastSent.delete(session.id);
    if (first) this.lastSent.set(created, first);
    this.deps.sessions.adoptQueued(created, [...(first ? [first] : []), ...queued]);
    return true;
  }

  /**
   * No model or provider can take over: tell the role when the earliest limit resets and try
   * its message again then. Without a known reset, nothing is retried (it would loop).
   */
  private allLimited(
    session: Session,
    current: ModelTarget,
    fallback: ReturnType<typeof afterLimit>,
    hit: Hit,
  ): void {
    const now = this.deps.now?.() ?? Date.now();
    const at = earliestLimit(fallback.limited, now);
    const data: ProviderSwitchData = {
      ...switchCause(hit, "no_fallback"),
      from: current.provider,
      fromModel: current.model,
      to: null,
      toModel: null,
      retryAt: at ?? hit.retryAt,
    };
    this.notice(session.id, hit.at, data, this.text(data));
    // Kept on the session, so the wait at the reset knows every limit still ahead.
    this.deps.repo.setStartMeta(session.id, (meta) => ({ ...(meta ?? EMPTY_META), fallback }));
    const first = this.lastSent.get(session.id);
    this.cancelWaiting(session.id);
    if (!at) {
      // No reset time is known: end as Limited, as AutoRetry did before the switcher took over
      // (#502), so the session is not left idle.
      this.deps.enterLimited?.(session.id, {
        turnId: hit.at.turnId,
        error: hit.error ?? { message: "usage limit", kind: "usage_limit" },
        cause: "no_reset",
        retries: 0,
      });
      return;
    }
    const ms = Math.max(0, Date.parse(at) - now);
    const timer = this.setTimer(() => void this.retry(session.id), ms);
    this.waiting.set(session.id, {
      timer,
      first,
      at,
      endpoint: hit.endpoint,
      retired: hit.retired,
      turn: hit.at,
    });
  }

  /** A limit reset: try the waiting message again, or wait for the next limit. */
  private async retry(sessionId: string): Promise<void> {
    const entry = this.waiting.get(sessionId);
    this.waiting.delete(sessionId);
    const found = this.deps.repo.find(sessionId);
    const session = found?.session;
    if (!entry || !session || session.archivedAt) return;
    const now = this.deps.now?.() ?? Date.now();
    const fallback = found.startMeta?.fallback ?? null;
    const limited = fallback?.limited ?? {};
    const current: ModelTarget = { provider: session.provider, model: session.model };
    const providers = this.deps.runner.providers();
    const role = session.role !== "agent";
    const next = pickTarget({
      approvedPaidModels: this.deps.settings.get().providers.approvedPaidModels,
      minContext: this.deps.repo.find(session.id)?.usage?.contextTokens,
      preferred: this.preferred(session),
      providers,
      ready: await this.readyProviders(),
      limited,
      now,
      readOnly: role,
      blockTrainingModels: this.blocksTraining(session),
      // The immediate switch never stays on the model that just failed; this retry runs at
      // a reset, so once every back-off has expired the current model may be tried again.
      exclude: earliestLimit(limited, now) ? current : undefined,
      benched: this.healthEnabled()
        ? (t) => (this.deps.health as ModelHealth).isBenched(t, now)
        : undefined,
    });
    if (!next) {
      // Still nothing: wait for the next limit to reset. With none ahead (no provider is
      // ready right now), check again shortly instead of dropping the waiting message: a
      // new message from the user cancels this wait (`sending`).
      const at = earliestLimit(limited, now);
      const ms = at ? Math.max(0, Date.parse(at) - now) : 60_000;
      const timer = this.setTimer(() => void this.retry(sessionId), ms);
      this.waiting.set(sessionId, { ...entry, timer, at: at ?? entry.at });
      return;
    }
    const effort = effortFor(
      providers.find((p) => p.id === next.provider),
      next.model,
      next.effort,
    );
    if (next.provider === session.provider) {
      await this.deps.sessions.update(session.id, { model: next.model, effort });
      this.stampModelSince(sessionId, now);
      if (entry.first) this.deps.sessions.adoptQueued(sessionId, [entry.first]);
      return;
    }
    const plan = fallback
      ? { ...fallback, until: null }
      : { home: current.provider, homeModel: current.model, until: null, limited };
    if (!role) {
      // The waiting message is the one to send again on the handed-off session.
      await this.handOff(session, next, effort, plan, {
        retryAt: entry.at,
        endpoint: entry.endpoint,
        retired: entry.retired,
        at: entry.turn,
        first: entry.first ?? null,
      });
      return;
    }
    // Preserve why the work waited, so the move's notice names the dead endpoint (not a
    // usage limit) when the role is replaced below (`moved` reads this hit).
    if (entry.turn)
      this.hits.set(sessionId, {
        retryAt: entry.at,
        at: entry.turn,
        endpoint: entry.endpoint,
        retired: entry.retired,
      });
    let created: Session | undefined;
    try {
      created = await this.deps.roles.fallBack(session, {
        provider: next.provider,
        model: next.model,
        effort,
        fallback: plan,
        first: entry.first,
      });
    } finally {
      this.hits.delete(sessionId);
    }
    if (!created && entry.first) this.deps.sessions.adoptQueued(sessionId, [entry.first]);
    if (created) this.stampModelSince(created.id, now);
  }

  private cancelWaiting(sessionId: string): void {
    const entry = this.waiting.get(sessionId);
    if (!entry) return;
    this.clearTimer(entry.timer);
    this.waiting.delete(sessionId);
  }

  /** Tell once about each configured model the provider no longer lists (free models come and go). */
  private noticeRemoved(session: Session, at: TurnRef): void {
    const providers = this.deps.runner.providers();
    const seen = new Set(this.deps.repo.find(session.id)?.startMeta?.noticedRemovedModels ?? []);
    let changed = false;
    for (const target of this.chain(session)) {
      const provider = providers.find((p) => p.id === target.provider);
      // A provider that lists no models yet (not detected) says nothing about one.
      if (!provider || provider.models.length === 0) continue;
      if (!target.model || findModel(provider, target.model)) continue;
      const key = targetKey(target);
      if (seen.has(key)) continue;
      seen.add(key);
      changed = true;
      const data: ProviderSwitchData = {
        reason: "model_removed",
        from: target.provider,
        fromModel: target.model,
        to: null,
        toModel: null,
        retryAt: null,
      };
      this.notice(session.id, at, data, this.text(data));
    }
    if (changed)
      this.deps.repo.setStartMeta(session.id, (meta) => ({
        ...(meta ?? EMPTY_META),
        noticedRemovedModels: [...seen],
      }));
  }

  private async readyProviders(): Promise<Set<string> | null> {
    try {
      return this.deps.ready ? new Set(await this.deps.ready()) : null;
    } catch (error) {
      this.deps.log?.(`provider switch: ${errorMessage(error)}`);
      return null;
    }
  }

  /**
   * A role's session was replaced (`RoleSessions.onMoved`): tell the user when it was a switch
   * at a usage limit, or the way back after its reset. A move by setting or a fresh start is the
   * user's own doing and needs no notice. A reset that changed only the model happens on the
   * same session (`from.id === to.id`).
   */
  moved(from: Session, to: Session, why: ReplaceReason): void {
    if (why !== "limit" && why !== "reset" && why !== "health") return;
    if (sameTarget(from, to)) return;
    const hit = this.hits.get(from.id);
    const probeAt =
      why === "health"
        ? (this.deps.health?.get({ provider: to.provider, model: to.model })?.lastProbeAt ?? null)
        : null;
    const data: ProviderSwitchData = {
      ...(why === "limit"
        ? switchCause(hit)
        : { reason: why === "health" ? ("health_recovered" as const) : ("limit_reset" as const) }),
      from: from.provider,
      fromModel: from.model,
      to: to.provider,
      toModel: to.model,
      retryAt: why === "limit" ? (hit?.retryAt ?? null) : probeAt,
    };
    const fallback = this.deps.repo.find(from.id)?.startMeta?.fallback;
    const home = fallback
      ? { provider: fallback.home, model: fallback.homeModel ?? null }
      : undefined;
    const message = this.text(data, home);
    // In the chat that hit the limit (now archived, or the same one for a model reset), and in
    // the new one once its turn starts.
    if (why === "limit" && hit) this.notice(from.id, hit.at, data, message);
    this.pending.set(to.id, { data, message });
    this.deps.inbox.put(this.inboxItem(to, message));
  }

  private text(data: ProviderSwitchData, home?: ModelTarget): string {
    const providers = this.deps.runner.providers();
    const full = (provider: string, model: string | null | undefined) =>
      model ? `${provider}/${model}` : provider;
    const names = {
      from: targetName(providers, { provider: data.from, model: data.fromModel ?? null }),
      to: data.to ? targetName(providers, { provider: data.to, model: data.toModel ?? null }) : "",
      home: home ? targetName(providers, home) : undefined,
      fromFull: full(data.from, data.fromModel),
      toFull: data.to ? full(data.to, data.toModel) : "",
    };
    return switchText(data, names, this.deps.timezone());
  }

  private inboxItem(to: Session, message: string): InboxItem {
    const now = new Date(this.deps.now?.() ?? Date.now()).toISOString();
    const project = to.projectId ? this.deps.projects.get(to.projectId) : null;
    const who = project ? `${roleName("pm")} of ${project.name}` : roleName("orchestrator");
    return {
      id: switchInboxId(to.role, to.projectId),
      kind: "message",
      status: "open",
      priority: "normal",
      notify: "failure",
      title: `${who} now runs on ${targetName(this.deps.runner.providers(), to)}`,
      body: message,
      projectId: to.projectId,
      sessionId: to.id,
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
    };
  }

  private notice(sessionId: string, at: TurnRef, data: ProviderSwitchData, message: string): void {
    this.deps.store.append([
      agentEventToNewEvent(sessionId, {
        type: "item.completed",
        threadId: at.threadId,
        turnId: at.turnId,
        item: {
          id: `provider-switch-${at.turnId}-${data.reason}${data.attempt ? `-${data.attempt}` : ""}`,
          kind: "notice",
          status: "completed",
          level: data.reason === "no_fallback" ? "warning" : "info",
          code: PROVIDER_SWITCH_CODE,
          message,
          data,
        },
      }),
    ]);
  }
}
