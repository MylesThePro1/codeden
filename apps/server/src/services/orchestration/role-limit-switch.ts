import {
  type AgentEventOf,
  agentEventToNewEvent,
  type InboxItem,
  PROVIDER_SWITCH_CODE,
  type ProviderInfo,
  type ProviderSwitchData,
  type QueuedMessage,
  type RawEventEnvelope,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { SettingsStore } from "../../settings-store";
import { errorMessage } from "../errors";
import type { InboxService } from "../inbox-service";
import { projectDefaultProvider, readProjectConfig } from "../projects/project-config";
import type { ProjectService } from "../projects/project-service";
import {
  findModel,
  limitKey,
  type MissingModel,
  type ModelCandidate,
  pickModel,
} from "../providers/model-choice";
import type { RunnerPort } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import { afterLimit, pickHome, roleName, switchText } from "./role-fallback";
import type { ReplaceReason, RoleSessions } from "./role-sessions";

export interface RoleLimitSwitchDeps {
  store: Pick<EventStore, "append">;
  repo: Pick<SessionRepo, "find">;
  roles: Pick<RoleSessions, "fallBack" | "switchModel" | "queueUntil">;
  inbox: Pick<InboxService, "put" | "list" | "close">;
  projects: Pick<ProjectService, "get">;
  settings: Pick<SettingsStore, "get">;
  /** The home runner: only a provider it loaded can take a role over. */
  runner: Pick<RunnerPort, "providers">;
  /**
   * Ids of the providers that can run new work now (installed and signed in). Without it, or
   * when it fails, every loaded provider counts as ready.
   */
  ready?: () => Promise<string[]>;
  /** The user's IANA timezone, for the reset time in the notice. */
  timezone: () => string;
  now?: () => number;
  log?: (message: string) => void;
}

type Sent = Pick<QueuedMessage, "input" | "from">;
type TurnRef = { threadId: string; turnId: string };
type Hit = { retryAt: string | null; at: TurnRef; fromModel: string | null };

/** The inbox item about a role's model switch: one per role, replaced by its next switch. */
export function switchInboxId(role: Session["role"], projectId: string | null): string {
  return role === "pm"
    ? `inbox:provider-switch:pm:${projectId}`
    : "inbox:provider-switch:orchestrator";
}

/**
 * "Switch automatically when a limit is hit" (§8.1, `settings.providers.autoSwitchOnLimit`, on
 * by default). When the root turn of the orchestrator's or a PM's session fails as
 * `usage_limit`, the role moves to the next model that is ready (`pickModel`): the role's
 * ordered list (`settings.providers.<role>.fallbackModels`), then its provider's other models,
 * then other providers. On the same provider the session is kept (its branch, history and
 * task) and only the model changes (`RoleSessions.switchModel`); across providers it is the
 * same replace step as a provider move (`RoleSessions.fallBack`). The message of the failed
 * turn is sent again either way. The switch is told in the role's chat (a `provider_switch`
 * notice in the failed turn and in the next turn) and in the inbox, so the status digest lists
 * it. Going back once the limit has reset is `RoleSessions`' own check on the role's next use;
 * its notice comes from here too (`moved`).
 *
 * Limits are tracked per provider and model, so one limited model never blocks another of the
 * same provider. With no model to take over, the message is queued until the limit resets and
 * a notice says when. A sign-in error or a broken prompt is not a usage limit and switches
 * nothing. Agent sessions are not moved here.
 */
export class RoleLimitSwitch {
  /** The last message sent to each role session, to send again if its turn hits a limit. */
  private readonly lastSent = new Map<string, Sent>();
  /** Notices for a new role session, shown in its first turn. */
  private readonly pending = new Map<string, { data: ProviderSwitchData; message: string }>();
  /** The limit a switch under way acts on, by the session that hit it. */
  private readonly hits = new Map<string, Hit>();
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly deps: RoleLimitSwitchDeps) {}

  /** A message is on its way to a role session (before the digest is added to it). */
  sending(session: Session, input: UserInput, from: QueuedMessage["from"]): void {
    if (session.role !== "agent") this.lastSent.set(session.id, { input, from });
  }

  onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId) continue;
      if (e.type === "agent.turn.started") {
        const event = e.payload as AgentEventOf<"turn.started">;
        const waiting = this.pending.get(e.sessionId);
        if (!waiting) continue;
        this.pending.delete(e.sessionId);
        this.notice(e.sessionId, event, waiting.data, waiting.message);
      } else if (e.type === "agent.turn.failed") {
        const event = e.payload as AgentEventOf<"turn.failed">;
        const session = this.deps.repo.find(e.sessionId)?.session;
        if (!session || session.role === "agent" || session.archivedAt) continue;
        if (session.rootThreadId && session.rootThreadId !== event.threadId) continue;
        if (event.error.kind !== "usage_limit") continue;
        if (!this.deps.settings.get().providers.autoSwitchOnLimit) continue;
        this.work = this.work
          .then(() => this.switch(session, event))
          .catch((error) => this.deps.log?.(`model switch: ${errorMessage(error)}`));
      }
    }
  }

  /** Resolves once the switches started so far are done (tests). */
  idle(): Promise<void> {
    return this.work;
  }

  private async switch(session: Session, event: AgentEventOf<"turn.failed">): Promise<void> {
    const now = this.deps.now?.() ?? Date.now();
    const retryAt = event.error.retryAt ?? null;
    const earlier = this.deps.repo.find(session.id)?.startMeta?.fallback ?? null;
    const providers = this.deps.runner.providers();
    const fromModel = session.model ?? defaultModel(providers, session.provider);
    const fallback = afterLimit(earlier, session.provider, fromModel, retryAt, now);
    const settings = this.deps.settings.get().providers;
    const role = session.role === "pm" ? settings.pm : settings.orchestrator;
    const project = session.projectId ? this.deps.projects.get(session.projectId) : null;
    const projectProvider = project ? projectDefaultProvider(project) : null;
    const preferred: ModelCandidate[] = [
      // The role's own choice first, then its ordered list, then the project's, then the defaults.
      {
        provider: role.provider === "auto" ? session.provider : role.provider,
        model: role.model,
      },
      ...role.fallbackModels,
      ...(project ? (readProjectConfig(project.path)?.fallbackModels ?? []) : []),
      ...(projectProvider
        ? [{ provider: projectProvider, model: project?.defaultModel ?? null }]
        : []),
      {
        provider: settings.agent.provider === "auto" ? session.provider : settings.agent.provider,
        model: settings.agent.model,
      },
    ];
    const missing: MissingModel[] = [];
    const to = pickModel({
      preferred,
      from: { provider: session.provider, model: fromModel },
      providers,
      ready: await this.readyProviders(),
      limited: fallback.limited,
      now,
      onMissing: (m) => missing.push(m),
    });
    const at = { threadId: event.threadId, turnId: event.turnId };
    if (!to) {
      const data: ProviderSwitchData = {
        reason: "no_fallback",
        from: session.provider,
        fromModel,
        to: null,
        retryAt,
      };
      const message = this.text(data) + skipped(missing);
      this.notice(session.id, at, data, message);
      const first = this.lastSent.get(session.id);
      const until = retryAt ?? fallback.limited[limitKey(session.provider, fromModel)];
      const queued = !!first && !!until && Date.parse(until) > now;
      if (queued && first && until) await this.deps.roles.queueUntil(session, first, until);
      // The run is not failed: its message waits in the queue for the reset.
      for (const item of this.deps.inbox.list({ sessionId: session.id })) {
        if (item.kind === "run_failed") {
          this.deps.inbox.close(item, "dismissed", { reason: "queued until the limit resets" });
        }
      }
      const who = session.role === "pm" ? roleName("pm") : roleName("orchestrator");
      this.deps.inbox.put(
        this.inboxItem(
          session,
          message,
          queued && until ? `${who} is queued until the limit resets` : undefined,
        ),
      );
      return;
    }
    const hit: Hit = { retryAt, at, fromModel };
    this.hits.set(session.id, hit);
    try {
      const first = this.lastSent.get(session.id);
      if (to.provider === session.provider) {
        const updated = await this.deps.roles.switchModel(session, {
          provider: to.provider,
          model: to.model,
          effort: to.effort,
          fallback,
          first,
        });
        if (updated) {
          this.lastSent.delete(session.id);
          this.announce(session, updated, "limit", hit, skipped(missing));
        }
      } else {
        const created = await this.deps.roles.fallBack(session, {
          provider: to.provider,
          model: to.model,
          effort: to.effort,
          fallback,
          first,
        });
        if (created) this.lastSent.delete(session.id);
      }
    } finally {
      this.hits.delete(session.id);
    }
  }

  private async readyProviders(): Promise<Set<string> | null> {
    try {
      return this.deps.ready ? new Set(await this.deps.ready()) : null;
    } catch (error) {
      this.deps.log?.(`model switch: ${errorMessage(error)}`);
      return null;
    }
  }

  /**
   * A role's session was replaced (`RoleSessions.onMoved`): tell the user when it was a switch
   * at a usage limit, or the way back after its reset. A move by setting or a fresh start is
   * the user's own doing and needs no notice.
   */
  moved(from: Session, to: Session, why: ReplaceReason): void {
    if (why !== "limit" && why !== "reset") return;
    if (from.provider === to.provider && from.model === to.model) return;
    this.announce(from, to, why, this.hits.get(from.id));
  }

  private announce(
    from: Session,
    to: Session,
    why: "limit" | "reset",
    hit?: Hit,
    extra = "",
  ): void {
    const data: ProviderSwitchData = {
      reason: why === "limit" ? "usage_limit" : "limit_reset",
      from: from.provider,
      to: to.provider,
      fromModel: why === "limit" ? (hit?.fromModel ?? from.model) : from.model,
      toModel: to.model,
      retryAt: why === "limit" ? (hit?.retryAt ?? null) : null,
    };
    const { home, homeModel } = pickHome(this.deps.repo.find(from.id)?.startMeta?.fallback ?? null);
    const message = this.text(data, home, homeModel) + extra;
    // In the chat that hit the limit (now archived or still open), and in the next turn.
    if (why === "limit" && hit) this.notice(from.id, hit.at, data, message);
    // The same session already shows it in the failed turn.
    if (to.id !== from.id) this.pending.set(to.id, { data, message });
    this.deps.inbox.put(this.inboxItem(to, message));
  }

  private name(provider: string): string {
    return this.deps.runner.providers().find((p) => p.id === provider)?.displayName ?? provider;
  }

  private modelName(provider: string, model: string | null | undefined): string {
    const providerName = this.name(provider);
    if (!model) return providerName;
    const info = this.deps.runner.providers().find((p) => p.id === provider);
    const entry = info ? findModel(info.models, model) : undefined;
    return `${providerName} · ${entry?.label ?? model}`;
  }

  private text(data: ProviderSwitchData, home?: string, homeModel?: string | null): string {
    const names = {
      from: this.modelName(data.from, data.fromModel),
      to: this.modelName(data.to ?? data.from, data.toModel),
      home: home ? this.modelName(home, homeModel) : undefined,
    };
    return switchText(data, names, this.deps.timezone());
  }

  private inboxItem(to: Session, message: string, title?: string): InboxItem {
    const now = new Date(this.deps.now?.() ?? Date.now()).toISOString();
    const project = to.projectId ? this.deps.projects.get(to.projectId) : null;
    const who = project ? `${roleName("pm")} of ${project.name}` : roleName("orchestrator");
    return {
      id: switchInboxId(to.role, to.projectId),
      kind: "message",
      status: "open",
      priority: "normal",
      notify: "failure",
      title: title ?? `${who} now runs on ${this.modelName(to.provider, to.model)}`,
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
          id: `provider-switch-${at.turnId}`,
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

/** A provider's default model id, as the runner lists it. */
function defaultModel(providers: readonly ProviderInfo[], provider: string): string | null {
  const info = providers.find((p) => p.id === provider);
  return (info?.models.find((m) => m.isDefault) ?? info?.models[0])?.id ?? null;
}

/** One line about configured models the provider no longer lists. */
function skipped(missing: readonly MissingModel[]): string {
  if (missing.length === 0) return "";
  const names = missing.map(({ candidate, suggestions }) => {
    const hint = suggestions.length ? `; did you mean ${suggestions.join(", ")}` : "";
    return `${candidate.provider}/${candidate.model} (no longer offered${hint})`;
  });
  return ` Skipped ${names.join(", ")}.`;
}
