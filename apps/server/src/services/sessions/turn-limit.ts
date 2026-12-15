import os from "node:os";
import type { Session, SystemUsage, WorkspaceState } from "@codeden/contracts";
import type { SettingsStore } from "../../settings-store";
import { SystemUsageSampler } from "../system-usage";
import type { Outbox } from "./outbox";
import type { SessionRepo } from "./repo";

/**
 * Memory kept for the OS, CodeDen and the user's own apps before agent turns share the rest.
 */
export const AUTO_MEMORY_RESERVE_BYTES = 2 * 1024 ** 3;
/** Room one agent turn may need at once: its CLI, language servers and builds. */
export const AUTO_MEMORY_PER_TURN_BYTES = 512 * 1024 ** 2;
/** Turns per core: each mostly waits on its model, but builds and checks use the CPU. */
export const AUTO_TURNS_PER_CORE = 1;
/** More turns than this only add contention, whatever the machine. */
export const AUTO_MAX_TURNS = 32;
/** How long an automatic size is reused before the computer is sampled again. */
export const AUTO_REFRESH_MS = 30_000;

/**
 * The most agent turns automatic sizing allows: what free memory leaves after the reserve,
 * and the processor cores, whichever is smaller (at least one, so work always moves).
 */
export function autoTurnLimit(usage: Pick<SystemUsage, "memory" | "cpu">): number {
  const free = Math.max(0, usage.memory.totalBytes - usage.memory.usedBytes);
  const byMemory = Math.floor(
    Math.max(0, free - AUTO_MEMORY_RESERVE_BYTES) / AUTO_MEMORY_PER_TURN_BYTES,
  );
  const byCores = Math.max(1, Math.floor(usage.cpu.cores * AUTO_TURNS_PER_CORE));
  return Math.max(1, Math.min(byMemory, byCores, AUTO_MAX_TURNS));
}

/** A turn waiting for a shared slot: where it is in line and the cap it waits under. */
export interface TurnWait {
  place: number;
  limit: number;
}

/** The one line a waiting session shows, with its place in line. */
export function turnWaitReason(wait: TurnWait): string {
  return `Waiting for a turn slot: ${wait.place} in line (${wait.limit} turn${
    wait.limit === 1 ? "" : "s"
  } at a time)`;
}

/** The session state a waiting turn shows: its reason, place and a retry time that never delays it. */
export function turnWaitState(wait: TurnWait): NonNullable<WorkspaceState["waiting"]> {
  return {
    // A slot can free at any moment: the drain retries on every session change instead.
    retryAt: new Date(0).toISOString(),
    reason: turnWaitReason(wait),
    turnSlot: { place: wait.place, limit: wait.limit },
  };
}

/** A held turn slot; releasing it hands the slot to the next turn. Idempotent. */
export interface TurnPermit {
  release(): void;
}

export type Admission =
  | { admitted: true; permit: TurnPermit }
  | { admitted: false; wait: TurnWait };

/** What starts turns needs from the limiter (`TurnLimit`); a no-op for tests without one. */
export interface TurnGate {
  limit(): number;
  admit(session: Pick<Session, "id" | "projectId" | "role" | "createdAt">): Admission;
}

const FREELY: TurnPermit = { release() {} };

/** Every turn admitted, for services built without a limiter. */
export const UNLIMITED_TURNS: TurnGate = {
  limit: () => Number.MAX_SAFE_INTEGER,
  admit: () => ({ admitted: true, permit: FREELY }),
};

export interface TurnLimitDeps {
  repo: Pick<SessionRepo, "activeAgentTurns" | "queued" | "find">;
  outbox: Pick<Outbox, "sessionsWithMessages" | "peek" | "count">;
  settings: Pick<SettingsStore, "get">;
  /** Samples the computer for automatic sizing; a real one when omitted. */
  usage?: Pick<SystemUsageSampler, "sample">;
  now?: () => number;
  log?: (message: string) => void;
}

/** A turn waiting for a slot, ordered by when its work was asked for. */
interface WaitingTurn {
  sessionId: string;
  projectId: string | null;
  since: string;
}

/**
 * The shared cap on agent turns across every project (`Settings.sessions.maxActiveTurns`).
 * A turn holds a slot from admission until its turn ends; follow-ups, review rounds, queued
 * messages and compaction all ask first. Orchestrator and project manager turns are exempt.
 *
 * The waiting order is the durable queue itself (sessions queued to start, and messages in the
 * outbox), oldest first, so a restart keeps the line. One project never takes the last slot
 * while another project's work waits.
 */
export class TurnLimit implements TurnGate {
  /** Slots taken by turns that are starting, before their session status says running. */
  private readonly reserved = new Map<string, string | null>();
  private auto: number;
  private autoAt = 0;
  private refreshing: Promise<void> | null = null;
  private readonly sampler: Pick<SystemUsageSampler, "sample">;
  private readonly now: () => number;

  constructor(private readonly deps: TurnLimitDeps) {
    this.now = deps.now ?? Date.now;
    this.sampler = deps.usage ?? new SystemUsageSampler();
    // A quick reading until the sampler's fuller one (vm_stat on macOS) comes back.
    this.auto = autoTurnLimit({
      memory: { usedBytes: os.totalmem() - os.freemem(), totalBytes: os.totalmem() },
      cpu: { percent: null, cores: os.cpus().length },
    });
  }

  /** The cap now: the setting, or automatic sizing from free memory and cores. */
  limit(): number {
    const setting = this.deps.settings.get().sessions.maxActiveTurns;
    if (typeof setting === "number") return setting;
    const now = this.now();
    if (now - this.autoAt >= AUTO_REFRESH_MS) {
      this.autoAt = now;
      void this.refresh();
    }
    return this.auto;
  }

  private refresh(): Promise<void> {
    this.refreshing ??= this.sampler
      .sample()
      .then((usage) => {
        this.auto = autoTurnLimit(usage);
      })
      .catch((error: unknown) => {
        this.deps.log?.(`turn limit: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }

  /**
   * Take a slot for this session's next turn, or say why it waits. Decided synchronously
   * after the cap is read, so two starts can never both see a free slot.
   */
  admit(session: Pick<Session, "id" | "projectId" | "role" | "createdAt">): Admission {
    if (session.role !== "agent") return { admitted: true, permit: FREELY };
    const limit = this.limit();
    const active = this.active();
    if (this.reserved.has(session.id)) {
      return { admitted: true, permit: this.reserve(session.id, session.projectId) };
    }
    if (active.has(session.id)) return { admitted: true, permit: FREELY };
    if (active.size >= limit) {
      return { admitted: false, wait: { place: this.place(session.id, session.createdAt), limit } };
    }
    const waiting = this.waiting();
    const anotherProjectWaits = waiting.some(
      (w) => w.sessionId !== session.id && w.projectId !== session.projectId,
    );
    const takesLastSlot = active.size + 1 >= limit;
    const onlyThisProject = active.size > 0 && [...active.values()].every((p) => p === session.projectId);
    if (takesLastSlot && onlyThisProject && anotherProjectWaits) {
      return { admitted: false, wait: { place: this.place(session.id, session.createdAt), limit } };
    }
    return { admitted: true, permit: this.reserve(session.id, session.projectId) };
  }

  private reserve(sessionId: string, projectId: string | null): TurnPermit {
    this.reserved.set(sessionId, projectId);
    return {
      release: () => {
        this.reserved.delete(sessionId);
      },
    };
  }

  /** Sessions holding a turn now, by id: running or waiting ones, and starting reservations. */
  private active(): Map<string, string | null> {
    const out = new Map<string, string | null>();
    for (const session of this.deps.repo.activeAgentTurns()) out.set(session.id, session.projectId);
    for (const [id, projectId] of this.reserved) if (!out.has(id)) out.set(id, projectId);
    return out;
  }

  /** Turns waiting for a slot: queued starts and queued messages, oldest first. */
  private waiting(): WaitingTurn[] {
    const out = new Map<string, WaitingTurn>();
    for (const session of this.deps.repo.queued()) {
      if (session.role !== "agent" || out.has(session.id)) continue;
      const found = this.deps.repo.find(session.id);
      const hasTurn =
        !!found?.startMeta?.pending?.input || this.deps.outbox.count(session.id) > 0;
      if (!hasTurn) continue;
      out.set(session.id, {
        sessionId: session.id,
        projectId: session.projectId,
        since: session.createdAt,
      });
    }
    for (const id of this.deps.outbox.sessionsWithMessages()) {
      if (out.has(id)) continue;
      const found = this.deps.repo.find(id);
      if (!found || found.session.role !== "agent") continue;
      // A running session's queued message waits behind its own turn: that turn has the slot.
      if (["created", "starting", "running", "waiting"].includes(found.session.status)) continue;
      const head = this.deps.outbox.peek(id);
      if (!head) continue;
      out.set(id, { sessionId: id, projectId: found.session.projectId, since: head.createdAt });
    }
    return [...out.values()].sort(
      (a, b) => a.since.localeCompare(b.since) || a.sessionId.localeCompare(b.sessionId),
    );
  }

  /** A session's place in line, 1-based; a new one joins behind the waiting work. */
  private place(sessionId: string, since: string): number {
    const waiting = this.waiting();
    const at = waiting.findIndex((w) => w.sessionId === sessionId);
    if (at >= 0) return at + 1;
    return waiting.filter((w) => w.since <= since).length + 1;
  }
}
