import os from "node:os";
import type { Session } from "@codeden/contracts";
import type { SettingsStore } from "../../settings-store";
import type { Outbox } from "./outbox";
import type { SessionRepo } from "./repo";

/**
 * The global turn limit (§7, §8.4): at most `settings.sessions.maxActiveTurns` agent turns run
 * at once across every project. It counts running turns, not sessions: a follow-up, a review
 * round or a queued message waits for a slot like a new session does. The orchestrator and the
 * project managers are outside it, since they are what the rest of the work waits on.
 *
 * Waiting work is ordered oldest first and spread over projects: when more than one project
 * has work, a project never takes every slot. Nobody starts while free memory is below the
 * reserve, however many slots are free.
 */

/** Free memory kept for the rest of the computer: no agent turn starts below it. */
export const TURN_MEMORY_RESERVE_BYTES = 2 * 1024 ** 3;
/** Memory one agent turn is expected to need, for the Automatic limit. */
export const TURN_MEMORY_PER_TURN_BYTES = 1.5 * 1024 ** 3;
/** The Automatic limit never goes above this: more turns than anyone can follow. */
export const TURN_LIMIT_MAX = 16;
/** Prefix of the waiting reason the turn limit writes on a session. */
export const TURN_WAIT_PREFIX = "Waiting for a free turn";
/** How long a held turn waits before it is looked at again. */
export const TURN_RETRY_MS = 5_000;

/** A turn waiting for a slot: a session that hasn't started, or a queued message. */
export interface TurnWait {
  sessionId: string;
  projectId: string | null;
  role: Session["role"];
  /** When the work began waiting (ISO): the session's creation or its oldest queued message. */
  since: string;
}

/** A turn asking for a slot, whether or not it is in the waiting list yet. */
export interface TurnCandidate {
  sessionId: string;
  projectId: string | null;
  role: Session["role"];
  /** Defaults to now: a message that just arrived goes after everything waiting. */
  since?: string;
}

export type TurnAdmission =
  | { ok: true }
  | { ok: false; reason: string; place: number };

export interface TurnLimiterDeps {
  repo: SessionRepo;
  outbox: Pick<Outbox, "sessionsWithMessages" | "list">;
  settings: Pick<SettingsStore, "get">;
  /** Free memory as last measured (null: not measured yet, the OS figure is used). */
  availableMemory?: () => number | null;
  /** Measure free memory again in the background (`SystemUsageSampler.sample`). */
  refreshMemory?: () => Promise<number | null>;
  cores?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/** Statuses of a session that can start a turn as soon as it is admitted. */
const READY = new Set<Session["status"]>(["queued", "idle", "interrupted", "failed"]);
/** Statuses of a session holding a turn: starting, in one, or blocked inside it. */
const ACTIVE = ["starting", "running", "waiting"] as Session["status"][];

const ordinal = (n: number): string => {
  const rest = n % 100;
  if (rest >= 11 && rest <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

const gb = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);

/**
 * The most turns at once this computer is sized for: one per 1.5 GB of memory above the
 * reserve, and never more than one per two processor cores.
 */
export function autoTurnLimit(input: { availableMemoryBytes: number; cores: number }): number {
  const byMemory = Math.floor(
    Math.max(0, input.availableMemoryBytes - TURN_MEMORY_RESERVE_BYTES) / TURN_MEMORY_PER_TURN_BYTES,
  );
  const byCores = Math.max(1, Math.floor(input.cores / 2));
  return Math.max(1, Math.min(TURN_LIMIT_MAX, Math.min(byMemory, byCores)));
}

/**
 * The waiting turns in the order slots go: oldest first within a project, and projects taken
 * in turn (round-robin) so a busy project can't take every slot. Projects are ordered by their
 * oldest waiting work.
 */
export function fairOrder(waits: readonly TurnWait[]): TurnWait[] {
  const sorted = [...waits].sort(
    (a, b) => a.since.localeCompare(b.since) || a.sessionId.localeCompare(b.sessionId),
  );
  const groups = new Map<string, TurnWait[]>();
  for (const wait of sorted) {
    const key = wait.projectId ?? "";
    const group = groups.get(key);
    if (group) group.push(wait);
    else groups.set(key, [wait]);
  }
  const lists = [...groups.values()];
  const order: TurnWait[] = [];
  while (order.length < sorted.length) {
    for (const list of lists) {
      const next = list.shift();
      if (next) order.push(next);
    }
  }
  return order;
}

export class TurnLimiter {
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: TurnLimiterDeps) {}

  /** Keep the memory reading fresh enough for admission decisions. */
  start(): void {
    if (!this.deps.refreshMemory || this.timer) return;
    const refresh = () => void this.refreshMemory();
    this.timer = setInterval(refresh, 15_000);
    this.timer.unref?.();
    refresh();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async refreshMemory(): Promise<void> {
    try {
      await this.deps.refreshMemory?.();
    } catch (error) {
      this.deps.log?.(`turn limit: could not read memory: ${String(error)}`);
    }
  }

  /** The most agent turns at once: the setting, or what this computer can take. */
  limit(): number {
    const choice = this.deps.settings.get().sessions.maxActiveTurns;
    if (choice !== "auto") return choice;
    return autoTurnLimit({
      availableMemoryBytes:
        this.deps.availableMemory?.() ?? os.freemem(),
      cores: this.deps.cores ?? os.cpus().length,
    });
  }

  /** Whether the session is outside the limit: the orchestrator and the project managers. */
  exempt(session: { role: Session["role"] }): boolean {
    return session.role !== "agent";
  }

  /** Why no turn may start now for lack of memory, or null. */
  memoryReason(): string | null {
    const available = this.deps.availableMemory?.() ?? os.freemem();
    if (available >= TURN_MEMORY_RESERVE_BYTES) return null;
    return `${TURN_WAIT_PREFIX}: low memory (${gb(available)} GB free, ${gb(TURN_MEMORY_RESERVE_BYTES)} GB kept free)`;
  }

  /** Every turn waiting for a slot, oldest first and spread over projects. */
  order(candidate?: TurnCandidate): TurnWait[] {
    return fairOrder(this.waiting(candidate));
  }

  /**
   * Whether `candidate` may start a turn now. When it may not, the reason says why (memory, or
   * its place in line) so the session can show it. `extraActive` counts turns on their way to a
   * runner that the session rows don't show yet.
   */
  admit(candidate: TurnCandidate, extraActive = 0): TurnAdmission {
    if (this.exempt(candidate)) return { ok: true };
    const order = this.order(candidate);
    const place = Math.max(1, order.findIndex((w) => w.sessionId === candidate.sessionId) + 1);
    const memory = this.memoryReason();
    if (memory) return { ok: false, reason: memory, place };
    const limit = this.limit();
    const active = this.activeSessions();
    const free = Math.max(0, limit - active.length - extraActive);
    const granted = free > 0 ? this.plan(order, free, active) : [];
    if (granted.includes(candidate.sessionId)) return { ok: true };
    return {
      ok: false,
      reason: `${TURN_WAIT_PREFIX}: ${ordinal(place)} in line (limit ${limit})`,
      place,
    };
  }

  /** Record on the session why it waits, keeping any other wait (a sign-in) it already has. */
  hold(session: Session, admission: { reason: string }): void {
    const existing = this.deps.repo.find(session.id)?.session.workspace?.waiting;
    if (existing?.login) return;
    if (existing && !existing.reason.startsWith(TURN_WAIT_PREFIX)) return;
    if (existing?.reason === admission.reason) return;
    this.deps.repo.update(session.id, (s) => ({
      ...s,
      workspace: {
        ...s.workspace,
        waiting: {
          reason: admission.reason,
          retryAt: new Date((this.deps.now?.() ?? Date.now()) + TURN_RETRY_MS).toISOString(),
        },
      },
    }));
  }

  /** Clear the turn-limit wait from a session (never another wait). */
  release(sessionId: string): void {
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session?.workspace?.waiting?.reason.startsWith(TURN_WAIT_PREFIX)) return;
    this.deps.repo.update(sessionId, (s) => ({
      ...s,
      workspace: { ...s.workspace, waiting: undefined },
    }));
  }

  /** Sessions holding a turn now (the exempt roles left out). */
  private activeSessions(): Session[] {
    return this.deps.repo
      .list({ status: ACTIVE })
      .filter((s) => !s.archivedAt && !this.exempt(s));
  }

  private waiting(candidate?: TurnCandidate): TurnWait[] {
    const byId = new Map<string, TurnWait>();
    const add = (wait: TurnWait) => {
      const current = byId.get(wait.sessionId);
      if (!current || wait.since < current.since) byId.set(wait.sessionId, wait);
    };
    for (const session of this.deps.repo.queued()) {
      if (session.archivedAt || this.exempt(session) || session.workspace?.waiting?.login) continue;
      add(this.waitOf(session));
    }
    for (const id of this.deps.outbox.sessionsWithMessages()) {
      const session = this.deps.repo.find(id)?.session;
      if (!session || session.archivedAt || this.exempt(session)) continue;
      if (!READY.has(session.status) || session.workspace?.waiting?.login) continue;
      add(this.waitOf(session, this.deps.outbox.list(id)[0]?.createdAt));
    }
    if (candidate && !byId.has(candidate.sessionId)) {
      add({
        sessionId: candidate.sessionId,
        projectId: candidate.projectId,
        role: candidate.role,
        since: candidate.since ?? new Date(this.deps.now?.() ?? Date.now()).toISOString(),
      });
    }
    return [...byId.values()];
  }

  private waitOf(session: Session, since?: string): TurnWait {
    return {
      sessionId: session.id,
      projectId: session.projectId,
      role: session.role,
      since: since ?? session.createdAt,
    };
  }

  /**
   * Which waiting turns take the `free` slots, in order: at most an even share per project
   * (`ceil(limit / projects)`) while another project still has room, so no project takes them
   * all. Fewer projects waiting means a bigger share each.
   */
  private plan(order: readonly TurnWait[], free: number, active: readonly Session[]): string[] {
    const projects = new Set<string | null>([
      ...active.map((s) => s.projectId),
      ...order.map((w) => w.projectId),
    ]);
    const cap = Math.max(1, Math.ceil(this.limit() / Math.max(1, projects.size)));
    const held = new Map<string | null, number>();
    for (const session of active) held.set(session.projectId, (held.get(session.projectId) ?? 0) + 1);
    const granted: string[] = [];
    for (const wait of order) {
      if (granted.length >= free) break;
      const now = held.get(wait.projectId) ?? 0;
      const another = [...projects].some((p) => p !== wait.projectId && (held.get(p) ?? 0) < cap);
      if (now >= cap && another) continue;
      granted.push(wait.sessionId);
      held.set(wait.projectId, now + 1);
    }
    return granted;
  }
}
