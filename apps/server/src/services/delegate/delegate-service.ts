import { randomUUID } from "node:crypto";
import {
  type AgentEventOf,
  type AutonomyLevel,
  DELEGATE_CAP_DEFAULT,
  DELEGATE_STALL_CRITICAL_MS,
  DELEGATE_STALL_WARN_MS,
  type DelegatePreset,
  DelegateRecord,
  type DelegateTaskRequest,
  delegatePresetCap,
  delegateWorkKey,
  type InboxItem,
  isActiveSession,
  minAutonomy,
  type Project,
  type ProviderInfo,
  type RawEventEnvelope,
  type Session,
  StartSessionRequest,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import { ToolError } from "../../mcp/define";
import { errorMessage } from "../errors";
import { finalAssistantMessage } from "../orchestration/asks";
import type { ProjectService } from "../projects/project-service";
import { assertModelAllowed } from "../providers/model-data-policy";
import type { SessionRepo, StoredStartMeta } from "../sessions/repo";
import type { SessionService } from "../sessions/session-service";
import { clipText, correctionText, delegateBrief, firstLine, groupText } from "./delegate-text";
import { checkDelegateResult, compileDelegateSchema } from "./schema-validation";

export interface DelegateServiceDeps {
  db: Db;
  store: EventStore;
  repo: SessionRepo;
  projects: ProjectService;
  sessions: Pick<SessionService, "start" | "send">;
  /** Providers as the runner hosting `sessionId` loads them (for the data-use gate). */
  providersOf: (sessionId: string) => ProviderInfo[];
  /** The user's default permission level (`settings.autonomy.default`). */
  defaultAutonomy?: () => AutonomyLevel;
  /** Delegate children working per parent at once (default `DELEGATE_CAP_DEFAULT`). */
  cap?: number;
  /** Quiet thresholds for the stall signal (defaults 450 s / 1200 s). */
  stallWarnMs?: number;
  stallCriticalMs?: number;
  /** Stall sweep interval (default 30 s). */
  sweepMs?: number;
  /** Debounce for a named group with no size (default 1 s). */
  groupWindowMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/** What a `delegate_task` call started. */
export interface DelegateStarted {
  status: "started" | "queued";
  childSessionId: string;
  delegationId: string;
  group: string;
  groupSize?: number;
  preset?: DelegatePreset;
  provider: string;
  model: string | null;
  autonomy: AutonomyLevel;
  worktree: "none" | "copy";
}

const RESULT_CLIP = 12_000;

/**
 * Cross-provider delegation from a coding session (#88). A parent agent calls `delegate_task`;
 * the child is an ordinary session started through `SessionService.start` (worktree and
 * conflict checks, role defaults, data-use gate) on any provider, linked by `parentSessionId`
 * and `startedBy: {kind: "agent", id: parent}`. Its turns are ordinary ledger rows, so its
 * cost counts in the project ledger and any budget read from it.
 *
 * Results are reported back as messages to the parent session: one message per group, held
 * until the group's expected (`groupSize`) or spawned children have all reported. A named group
 * without a size batches completions that arrive together (a short debounce, re-armed while
 * children are still running). Children never approve anything: their approvals and questions
 * stay in the user's inbox, and the parent is told once per item.
 */
export class DelegateService {
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  private sweepTimer: NodeJS.Timeout | undefined;
  /** Delegate children this process knows (seeded at start, added at spawn). */
  private readonly known = new Set<string>();
  /** Last event time per delegate child (the stall signal's quiet clock). */
  private readonly lastSeen = new Map<string, number>();
  /** Armed group flushes: `parentId:group` -> timer. */
  private readonly groupTimers = new Map<string, NodeJS.Timeout>();
  /**
   * Groups with a delivery in flight (`parentId:group`). Claimed synchronously before the
   * parent send is awaited, so a concurrent finalize or group timer cannot send the same
   * batch twice; cleared when the send settles (members are marked delivered only on success).
   */
  private readonly deliveringGroups = new Set<string>();

  constructor(private readonly deps: DelegateServiceDeps) {}

  start(): void {
    this.stopped = false;
    for (const session of this.deps.repo.list({ role: "agent" })) {
      const record = this.recordOf(session.id);
      if (!record) continue;
      this.known.add(session.id);
      const seen = record.lastActivityAt
        ? Date.parse(record.lastActivityAt)
        : Date.parse(session.createdAt);
      if (Number.isFinite(seen)) this.lastSeen.set(session.id, seen);
    }
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
    this.sweepTimer = setInterval(() => this.sweepStalls(), this.deps.sweepMs ?? 30_000);
    this.sweepTimer.unref?.();
    // Restart recovery: a group that reported but was not delivered before the stop (or was
    // mid-wait) is re-checked now, deferred like the other event reactions.
    const pending = new Set<string>();
    for (const sessionId of this.known) {
      const record = this.recordOf(sessionId);
      if (record && record.state !== "delivered") {
        pending.add(`${record.parentSessionId}:${record.group}`);
      }
    }
    if (pending.size > 0) {
      setImmediate(() => {
        if (this.stopped) return;
        for (const key of pending) {
          const sep = key.indexOf(":");
          this.maybeDeliver(key.slice(0, sep), key.slice(sep + 1));
        }
      });
    }
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    for (const timer of this.groupTimers.values()) clearTimeout(timer);
    this.groupTimers.clear();
    this.deliveringGroups.clear();
  }

  /** Delegate children of `parentId` (optionally one group), oldest first, with their records. */
  childrenOf(
    parentId: string,
    group?: string,
  ): Array<{ session: Session; record: DelegateRecord }> {
    const parent = this.deps.repo.find(parentId)?.session;
    if (!parent?.projectId) return [];
    return this.deps.repo
      .list({ projectId: parent.projectId, role: "agent" })
      .filter((s) => s.parentSessionId === parentId)
      .flatMap((session) => {
        const record = this.recordOf(session.id);
        return record && (!group || record.group === group) ? [{ session, record }] : [];
      })
      .reverse();
  }

  /**
   * Start one delegate child for `parentId`. Throws `ToolError`/`ServiceError` with a message
   * the caller can act on; nothing is started when any gate refuses (cap, nesting, data use,
   * schema, conflict), so a refusal never leaves a half-started child behind.
   */
  async delegate(
    input: DelegateTaskRequest,
    caller: { parentSessionId: string | null; projectId: string | null },
  ): Promise<DelegateStarted> {
    const parentId = caller.parentSessionId;
    if (!parentId) throw new ToolError("delegate_task needs a session");
    const parent = this.deps.repo.find(parentId)?.session;
    if (parent?.role !== "agent") {
      throw new ToolError("delegate_task is only available to agent sessions in a project");
    }
    if (!parent.projectId) throw new ToolError("delegate_task needs a project session");
    if (caller.projectId && caller.projectId !== parent.projectId) {
      throw new ToolError("delegate_task is bound to its own session's project");
    }
    const project = this.projectOf(parent.projectId);
    // One level only: a delegate child that delegates multiplies sessions and cost invisibly.
    if (this.recordOf(parentId)) {
      throw new ToolError(
        "This session is itself a delegate child, so it cannot delegate further. Report to the parent session instead.",
      );
    }
    const cap = this.deps.cap ?? DELEGATE_CAP_DEFAULT;
    const siblings = this.childrenOf(parentId);
    const working = siblings.filter(
      ({ session, record }) => record.state === "running" && isActiveSession(session),
    );
    if (working.length >= cap) {
      throw new ToolError(
        `This session already has ${working.length} delegate children working (cap ${cap} per parent). Wait for one to report, or stop it with stop_session.`,
      );
    }
    if (input.outputSchema !== undefined) compileDelegateSchema(input.outputSchema);

    const provider = input.provider && input.provider !== "auto" ? input.provider : parent.provider;
    const model = input.model ?? (provider === parent.provider ? parent.model : null);
    const providerInfo = this.deps.providersOf(parentId).find((p) => p.id === provider);
    // The data-use gate (#10), at spawn, before anything starts: a may-train model never takes
    // a blocking project's text. `unknown` is not blocked, as #10 shipped it; the session
    // service re-checks the model it finally picks.
    if (providerInfo) assertModelAllowed(project, providerInfo, model);

    // On an Unrestricted default, agent-started children run Unrestricted too, even when the
    // parent started under a lower level (#699). Only deliberately read-only children stay
    // read-only, and a read-only child never asks for approval.
    const userDefault = project.autonomy ?? this.deps.defaultAutonomy?.();
    const presetCap = delegatePresetCap(input.preset);
    const readOnly =
      parent.autonomy === "read_only" ||
      input.autonomy === "read_only" ||
      presetCap === "read_only";
    let autonomy: AutonomyLevel;
    if (userDefault === "unrestricted" && !readOnly) {
      autonomy = "unrestricted";
    } else {
      autonomy = parent.autonomy;
      if (input.autonomy) autonomy = minAutonomy(autonomy, input.autonomy);
      if (presetCap) autonomy = minAutonomy(autonomy, presetCap);
    }

    const worktree = input.worktree ?? "none";
    const delegationId = randomUUID();
    const group = input.group ?? delegationId;
    if (input.groupSize) {
      const sized = siblings.find(
        ({ record }) => record.group === group && record.state !== "delivered" && record.groupSize,
      );
      if (sized && sized.record.groupSize !== input.groupSize) {
        throw new ToolError(
          `Group "${group}" already expects ${sized.record.groupSize} children; this call says ${input.groupSize}. Use one size for the group.`,
        );
      }
    }

    const purpose = firstLine(input.goal, 300) || "Delegated task";
    const brief = delegateBrief(parent.id, input);
    const req = StartSessionRequest.parse({
      projectId: parent.projectId,
      role: "agent",
      provider,
      model: model ?? undefined,
      effort: input.effort,
      largeContext: input.largeContext,
      autonomy,
      purpose,
      title: `Delegate: ${firstLine(input.goal, 180)}`.slice(0, 200),
      workKey: delegateWorkKey(group, delegationId),
      scope: input.scope,
      workspace:
        worktree === "copy" ? { mode: "worktree" } : { mode: "existing", path: parent.cwd },
      startedBy: { kind: "agent", id: parentId },
      parentSessionId: parentId,
      input: { text: brief, attachments: [], from: "codeden" },
      delegate: {
        id: delegationId,
        parentSessionId: parentId,
        group,
        groupSize: input.groupSize,
        preset: input.preset,
        goal: input.goal,
        outputSchema: input.outputSchema,
      },
    });
    const result = await this.deps.sessions.start(req);
    if (result.status === "conflict") {
      const keys = result.existing.map((w) => w.workKey).join(", ");
      throw new ToolError(
        `Nothing was delegated: matching work is already running or queued (${keys}). Narrow the scope or wait for it to finish.`,
      );
    }
    if (result.status !== "started" && result.status !== "queued") {
      throw new ToolError(`Nothing was delegated (the start returned "${result.status}").`);
    }
    this.known.add(result.sessionId);
    this.lastSeen.set(result.sessionId, this.now());
    // A named group with no size batches what is spawned together: a new spawn re-arms its flush.
    this.armGroup(parentId, group);
    return {
      status: result.status,
      childSessionId: result.sessionId,
      delegationId,
      group,
      groupSize: input.groupSize,
      preset: input.preset,
      provider,
      model,
      autonomy,
      worktree,
    };
  }

  // ---------------------------------------------------------------- reporting

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      const sessionId = e.sessionId;
      if (!sessionId || !this.known.has(sessionId)) continue;
      this.lastSeen.set(sessionId, this.now());
      if (e.type === "agent.turn.completed") {
        const event = e.payload as AgentEventOf<"turn.completed">;
        setImmediate(
          () => void this.afterTurn(sessionId, event).catch((err) => this.logErr(sessionId, err)),
        );
      } else if (e.type === "session.updated") {
        const { session } = e.payload as { session: Session };
        if (session.status === "failed" || session.status === "stopped") {
          setImmediate(
            () => void this.finalizeFailed(sessionId).catch((err) => this.logErr(sessionId, err)),
          );
        }
      } else if (e.type === "inbox.created") {
        const { item } = e.payload as { item: InboxItem };
        if (item.kind === "approval" || item.kind === "question") {
          setImmediate(
            () =>
              void this.notifyNeedsInput(sessionId, item).catch((err) =>
                this.logErr(sessionId, err),
              ),
          );
        }
      }
    }
  }

  /** A root turn of a delegate child completed: validate its result, correct once, or report it. */
  private async afterTurn(sessionId: string, event: AgentEventOf<"turn.completed">): Promise<void> {
    if (this.stopped) return;
    const found = this.deps.repo.find(sessionId);
    const record = this.recordOf(sessionId);
    if (!found || !record || record.state !== "running") return;
    const session = found.session;
    if (session.rootThreadId !== event.threadId) return;
    if (this.deps.repo.turn(sessionId, event.turnId)?.kind === "compact") return;

    const failedOutcome =
      session.result &&
      (session.result.outcome === "failed" || session.result.outcome === "blocked");
    // The result of this turn: a `finish` summary recorded during it wins, else its final
    // message (a stale summary from an earlier turn must not shadow a correction reply).
    const turn = this.deps.repo.turn(sessionId, event.turnId);
    const freshResult =
      session.result && (!turn || Date.parse(session.result.at) >= Date.parse(turn.startedAt))
        ? session.result
        : null;
    const text =
      freshResult?.summary ||
      finalAssistantMessage(this.deps.db, sessionId, event.turnId) ||
      session.result?.summary ||
      "";

    if (record.outputSchema !== undefined && !failedOutcome) {
      const check = checkDelegateResult(compileDelegateSchema(record.outputSchema), text);
      if (!check.valid && record.corrections === 0) {
        this.updateRecord(sessionId, (r) => ({
          ...r,
          corrections: 1,
          lastActivityAt: new Date(this.now()).toISOString(),
        }));
        try {
          await this.deps.sessions.send(
            sessionId,
            {
              input: {
                text: correctionText(record.outputSchema, check.errors, text),
                attachments: [],
                from: "codeden",
              },
              whenBusy: "queue",
            },
            "codeden",
          );
        } catch (error) {
          // No correction turn will come: report the raw result now, flagged, instead of
          // stranding the child (and its group) running forever.
          this.finalize(sessionId, {
            text,
            schemaValid: false,
            errors: [...check.errors, `correction turn could not be sent: ${errorMessage(error)}`],
          });
        }
        return;
      }
      this.finalize(sessionId, { text, schemaValid: check.valid, errors: check.errors });
      return;
    }
    this.finalize(sessionId, {
      text,
      schemaValid: record.outputSchema !== undefined ? false : undefined,
      errors: failedOutcome ? [`child reported outcome "${session.result?.outcome}"`] : undefined,
      failed: Boolean(failedOutcome),
    });
  }

  /** A child that ended without a completed turn (failed, stopped): its group still reports. */
  private async finalizeFailed(sessionId: string): Promise<void> {
    const record = this.recordOf(sessionId);
    if (record?.state !== "running") return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return;
    let text = session.result?.summary ?? "";
    if (!text && session.rootThreadId) {
      const turns = this.deps.repo.rootTurnIds(session);
      for (const turnId of [...turns].reverse()) {
        text = finalAssistantMessage(this.deps.db, sessionId, turnId) ?? "";
        if (text) break;
      }
    }
    this.finalize(sessionId, {
      text,
      schemaValid: record.outputSchema !== undefined ? false : undefined,
      errors: [`child ${session.status}`],
      failed: true,
    });
  }

  /** Record a child's kept result and try to flush its group to the parent. */
  private finalize(
    sessionId: string,
    result: { text: string; schemaValid?: boolean; errors?: string[]; failed?: boolean },
  ): void {
    const record = this.recordOf(sessionId);
    if (record?.state !== "running") return;
    this.updateRecord(sessionId, (r) => ({
      ...r,
      state: "done",
      schemaValid: result.schemaValid,
      schemaErrors: result.errors,
      resultText: clipText(result.text, RESULT_CLIP),
      lastActivityAt: new Date(this.now()).toISOString(),
    }));
    this.maybeDeliver(record.parentSessionId, record.group);
  }

  /** Tell the parent once that a child is waiting on the user (the item itself stays actionable). */
  private async notifyNeedsInput(sessionId: string, item: InboxItem): Promise<void> {
    const record = this.recordOf(sessionId);
    if (record?.state !== "running" || record.approvalNotified.includes(item.id)) return;
    this.updateRecord(sessionId, (r) => ({
      ...r,
      approvalNotified: [...r.approvalNotified, item.id],
    }));
    const kind = item.kind === "approval" ? "an approval" : "a question";
    await this.sendToParent(
      record.parentSessionId,
      [
        `Delegate child ${sessionId} ("${firstLine(record.goal, 120)}") is waiting on ${kind} from the user: "${item.title}" (inbox item ${item.id}, session ${sessionId}).`,
        "Approvals and questions stay with the user in the inbox; a delegate child cannot approve itself, and neither can you. Do not retry its work: its result still arrives as one grouped message when it finishes.",
      ].join("\n"),
    );
  }

  /** The size a group declared (`groupSize` on its members), or undefined when it named none. */
  private declaredSize(
    members: Array<{ record: DelegateRecord }>,
    done: Array<{ record: DelegateRecord }>,
  ): number | undefined {
    const declared = members.reduce((max, m) => Math.max(max, m.record.groupSize ?? 0), 0);
    if (declared > 0) return declared;
    // An unnamed group is one delegation by construction (its name is the delegation id).
    return done[0]?.record.group === done[0]?.record.id ? 1 : undefined;
  }

  /**
   * Flush a group when it has reported enough, derived from actual membership:
   * - `groupSize` reported → deliver now (all reported members, even if the group was
   *   over-filled past its declared size: extras are included, never stranded).
   * - otherwise settle: when nothing is running, a quiet window flushes whatever reported
   *   as a partial batch. An under-filled group (a later spawn was refused, or the parent
   *   simply stopped) therefore still reports its successes exactly once, flagged partial,
   *   instead of waiting forever for members that will not come.
   */
  private maybeDeliver(parentId: string, group: string): void {
    const members = this.childrenOf(parentId, group).filter((m) => m.record.state !== "delivered");
    const done = members.filter((m) => m.record.state === "done");
    if (done.length === 0) return;
    const declared = this.declaredSize(members, done);
    if (declared !== undefined && done.length >= declared) {
      void this.deliver(parentId, group, done, null).catch((err) => this.logErr(parentId, err));
      return;
    }
    // Still expecting reports, or a named group with no size batching what arrives together:
    // settle after a quiet window (re-armed while anything is running or newly spawned).
    this.armGroup(parentId, group);
  }

  /** Re-arm a group's settle timer; on expiry it flushes whatever has reported (partial if short). */
  private armGroup(parentId: string, group: string): void {
    const key = `${parentId}:${group}`;
    const existing = this.groupTimers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(
      () => {
        this.groupTimers.delete(key);
        if (this.stopped) return;
        const members = this.childrenOf(parentId, group).filter(
          (m) => m.record.state !== "delivered",
        );
        const done = members.filter((m) => m.record.state === "done");
        const running = members.filter((m) => m.record.state === "running");
        if (done.length === 0) return;
        if (running.length > 0) {
          this.armGroup(parentId, group);
          return;
        }
        const declared = this.declaredSize(members, done);
        const partial =
          declared !== undefined && done.length < declared
            ? { reported: done.length, expected: declared }
            : null;
        void this.deliver(parentId, group, done, partial).catch((err) =>
          this.logErr(parentId, err),
        );
      },
      Math.max(0, this.deps.groupWindowMs ?? 1_000),
    );
    timer.unref?.();
    this.groupTimers.set(key, timer);
  }

  /**
   * Send the one grouped message for a batch of reported children, then mark them delivered.
   * The group is claimed in-flight synchronously, before the send is awaited: a concurrent
   * finalize or settle timer for the same group sees the claim and does not send again.
   * Members are marked delivered only after the send succeeds, so a failed send can retry;
   * whatever reported while this batch was in flight is re-checked right after.
   */
  private async deliver(
    parentId: string,
    group: string,
    done: Array<{ session: Session; record: DelegateRecord }>,
    partial: { reported: number; expected: number } | null,
  ): Promise<void> {
    const key = `${parentId}:${group}`;
    if (this.deliveringGroups.has(key)) return;
    this.deliveringGroups.add(key);
    try {
      const text = groupText(group, done, (id) => this.deps.repo.find(id)?.usage ?? null, partial);
      await this.sendToParent(parentId, text);
      const at = new Date(this.now()).toISOString();
      for (const { session } of done) {
        this.updateRecord(session.id, (r) =>
          r.state === "done" ? { ...r, state: "delivered", deliveredAt: at } : r,
        );
      }
    } finally {
      this.deliveringGroups.delete(key);
    }
    this.maybeDeliver(parentId, group);
  }

  // ---------------------------------------------------------------- stall signal

  /** Children quiet past a threshold are signalled to their parent once per level. */
  sweepStalls(): void {
    if (this.stopped) return;
    const now = this.now();
    const warn = this.deps.stallWarnMs ?? DELEGATE_STALL_WARN_MS;
    const critical = Math.max(this.deps.stallCriticalMs ?? DELEGATE_STALL_CRITICAL_MS, warn);
    for (const sessionId of [...this.known]) {
      const record = this.recordOf(sessionId);
      if (record?.state !== "running") continue;
      const session = this.deps.repo.find(sessionId)?.session;
      // A child still starting is the start sweep's business (10 min, §#5), not a stall:
      // only a running or user-waiting child going quiet is this signal.
      if (
        !session ||
        session.archivedAt ||
        (session.status !== "running" && session.status !== "waiting")
      )
        continue;
      const last =
        this.lastSeen.get(sessionId) ??
        (record.lastActivityAt ? Date.parse(record.lastActivityAt) : Date.parse(session.createdAt));
      if (!Number.isFinite(last)) continue;
      const quiet = now - last;
      const level = quiet >= critical ? 2 : quiet >= warn ? 1 : 0;
      if (level <= record.stalledLevel) continue;
      this.updateRecord(sessionId, (r) => ({
        ...r,
        stalledLevel: level,
        lastActivityAt: new Date(last).toISOString(),
      }));
      const text = [
        `Delegate child ${sessionId} ("${firstLine(record.goal, 120)}") has been quiet for ${Math.round(quiet / 1000)}s${level === 2 ? " (past the critical threshold)" : ""}; its status is ${session.status}.`,
        session.status === "waiting"
          ? "It is most likely waiting on an approval or question in the user's inbox."
          : "It may have stalled; its grouped result still follows when it reports. Nothing to do unless it stays quiet.",
      ].join(" ");
      void this.sendToParent(record.parentSessionId, text).catch((err) =>
        this.logErr(sessionId, err),
      );
    }
  }

  // ---------------------------------------------------------------- helpers

  private async sendToParent(parentId: string, text: string): Promise<void> {
    await this.deps.sessions.send(
      parentId,
      { input: { text, attachments: [], from: "codeden" }, whenBusy: "queue" },
      "codeden",
    );
  }

  private recordOf(sessionId: string): DelegateRecord | undefined {
    const meta = this.deps.repo.find(sessionId)?.startMeta;
    const raw = (meta as { delegate?: unknown } | null | undefined)?.delegate;
    if (!raw) return undefined;
    const parsed = DelegateRecord.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  }

  private updateRecord(sessionId: string, fn: (record: DelegateRecord) => DelegateRecord): void {
    const fallback: StoredStartMeta = {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    };
    this.deps.repo.setStartMeta(sessionId, (meta) => {
      const record = this.recordOf(sessionId);
      if (!record) return meta ?? fallback;
      return { ...(meta ?? fallback), delegate: fn(record) };
    });
  }

  private projectOf(projectId: string): Project {
    try {
      return this.deps.projects.get(projectId);
    } catch {
      throw new ToolError(`No project ${projectId}`);
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private logErr(sessionId: string, error: unknown): void {
    this.deps.log?.(`delegate for ${sessionId}: ${errorMessage(error)}`);
  }
}
