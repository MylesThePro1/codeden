import os from "node:os";
import {
  SERVICE_TURN_LIMITS,
  type Session,
  type Settings,
  subProviderOf,
} from "@codeden/contracts";
import { ServiceError } from "../errors";
import { type MachinePressure, machinePressureMessage } from "./machine-pressure";

/**
 * Memory kept free before another turn starts, in bytes: the OS, CodeDen itself and the
 * user's other apps. A turn is never started while less than this is free (the first one
 * always runs, or CodeDen could do nothing on a full machine).
 */
export const TURN_MEMORY_RESERVE_BYTES = 1024 ** 3;
/**
 * Memory one running agent turn is assumed to need, in bytes: its provider CLI process and
 * the tools it runs. Automatic allows as many turns as fit in free memory beside the reserve.
 */
export const TURN_MEMORY_BYTES = 512 * 1024 ** 2;

/** What the turn limit reads from the machine. */
export interface TurnMachine {
  /** Memory the OS can hand out now, in bytes (`SystemUsage` memory, total minus used). */
  freeBytes: number;
  /** Logical processor cores. */
  cores: number;
}

/**
 * The most turns `auto` allows: as many as free memory fits beside the reserve, one per
 * processor core at most, and at least one (the first turn always runs).
 */
export function autoTurnLimit(machine: TurnMachine): number {
  const byMemory = Math.floor(
    Math.max(0, machine.freeBytes - TURN_MEMORY_RESERVE_BYTES) / TURN_MEMORY_BYTES,
  );
  return Math.max(1, Math.min(Math.max(1, machine.cores), byMemory));
}

/** Whether one more turn fits: the first always does, another only while the reserve is free. */
export function memoryAllowsTurn(machine: TurnMachine, active: number): boolean {
  return active === 0 || machine.freeBytes >= TURN_MEMORY_RESERVE_BYTES;
}

/** The refusal of a turn that has no shared slot (#3). */
export function turnLimitError(reason: string): ServiceError {
  return new ServiceError(409, "turn_limit", reason);
}

/** Whether `error` is a turn held for a shared slot. */
export function isTurnLimitError(error: unknown): boolean {
  return error instanceof ServiceError && error.code === "turn_limit";
}

/** What the limiter needs from the session table. */
export interface TurnLimitRepo {
  /** Agent sessions in a turn (running, or waiting on the user), every project. */
  inTurn(): Session[];
  /** Sessions a restart left waiting for a shared turn slot (the wait is kept on them). */
  waitingForTurn(): Session[];
  find(id: string): { session: Session } | undefined;
  update(id: string, change: (s: Session) => Session): Session;
}

export interface TurnLimitSettings {
  get(): Pick<Settings, "sessions">;
}

export interface SharedTurnLimitDeps {
  repo: TurnLimitRepo;
  settings: TurnLimitSettings;
  /** Free memory and cores when the cached reading is old; the System panel's sampler by default. */
  machine?: () => Promise<TurnMachine>;
  /** Cached machine pressure; admission reads this synchronously and never probes. */
  pressure?: () => MachinePressure | null;
  /** Wakes the queue when pressure enters or clears; pressure does not interrupt holders. */
  onPressureChange?: (listener: () => void) => () => void;
  /** Turns the session's model can run at once now, when its provider reports that (freecode). */
  parallelTurns?: (session: Session) => number | undefined;
  /** A waiting turn may start now: start it (admission is checked again on the way). */
  onSlot: (sessionId: string) => void;
  /**
   * Whether a session still has something to serve (a queued message, a pending start). A
   * waiter with nothing left is dropped instead of blocking the line. Absent: every waiter is
   * kept (the line is only cleaned when a slot frees).
   */
  hasWork?: (sessionId: string) => boolean;
  log?: (message: string) => void;
  /** How often the machine is read again and waiting turns retried (default 30 s). */
  retryMs?: number;
}

interface Waiter {
  projectId: string | null;
  since: string;
  /** The reason last written, to skip unchanged updates. */
  reason?: string;
}

/** Statuses a held turn can resume from: queued for its start, or settled with a message waiting. */
const RESUMABLE = new Set(["created", "queued", "starting", "idle", "interrupted", "failed"]);

/**
 * The shared turn limit across every project and runner (#3). A turn takes one of
 * `Settings.sessions.maxActiveTurns` slots (a number, or `auto` from free memory and cores);
 * one that can't waits, oldest first, and says why and its place in line on its session. The
 * orchestrator and project managers are outside it, both ways: they neither take a slot nor
 * wait for one. No project takes every slot while another project has a turn waiting.
 *
 * A service that takes only so many turns at once (`SERVICE_TURN_LIMITS`) holds back its own
 * turns: they wait in the same line, and turns on other services pass them.
 *
 * Slots are held by sessions in a turn (running or waiting on the user, read from the
 * database) and by turns being started or delivered right now (in memory). Waits are kept on
 * the session itself (`workspace.waiting` with `kind: "turn"`), so a restart puts the line
 * back in order and serves it again.
 */
export class SharedTurnLimit {
  /** Turns admitted and on their way to their session, not in the session's status yet. */
  private readonly reserved = new Set<string>();
  /** Held turns, in line order (oldest first). */
  private readonly waiting = new Map<string, Waiter>();
  private machine: TurnMachine = { freeBytes: os.freemem(), cores: os.cpus().length };
  private timer?: NodeJS.Timeout;
  private pumping = false;
  private unsubscribePressure?: () => void;

  constructor(private readonly deps: SharedTurnLimitDeps) {
    this.restore();
    this.unsubscribePressure = deps.onPressureChange?.(() => {
      this.rewriteReasons();
      this.pump();
    });
  }

  /** Read the machine once and then retry waiting turns every `retryMs`. */
  start(): void {
    if (this.timer) return;
    void this.sample().then(() => this.pump());
    this.timer = setInterval(() => {
      void this.sample().then(() => this.pump());
    }, this.deps.retryMs ?? 30_000);
    this.timer.unref?.();
    this.pump();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.unsubscribePressure?.();
    this.unsubscribePressure = undefined;
  }

  /** Read free memory and cores now (the System panel's sampler, or a test's fixed machine). */
  async sample(): Promise<void> {
    if (!this.deps.machine) return;
    try {
      this.machine = await this.deps.machine();
    } catch (error) {
      this.deps.log?.(`turn limit: could not read the machine: ${String(error)}`);
    }
  }

  /** The limit now: the setting, or for `auto` what this machine allows. */
  limit(): number {
    const max = this.deps.settings.get().sessions.maxActiveTurns;
    return max === "auto" ? autoTurnLimit(this.machine) : max;
  }

  /**
   * Take a slot for this session's next turn, or put it in line and say no. Exempt roles
   * (the orchestrator and PMs) always pass and never take one. Synchronous: the decision and
   * the reservation can't interleave with another start.
   */
  admit(session: Session): boolean {
    if (session.role !== "agent") return true;
    if (this.reserved.has(session.id)) return true;
    // A waiter whose work is gone (a rejected turn, a deleted message) never blocks a send. The
    // session asking has work by asking: a queued start clears its plan just before (#459).
    this.prune(session.id);
    // A sign-in is the real reason it waits: leave that wait alone.
    if (session.workspace?.waiting?.login && !this.waiting.has(session.id)) return false;
    const holders = this.holders();
    // Pressure holds only a new turn, not a session already in a turn or a resumed slot.
    if (this.deps.pressure?.() && !holders.has(session.id)) {
      this.wait(session);
      return false;
    }
    // Its own turn is already running (a resume after a restart): it holds its slot.
    if (holders.has(session.id)) {
      this.waiting.delete(session.id);
      this.clearWaiting(session);
      return true;
    }
    // Never jump the line: a new turn waits behind those already waiting.
    if (!this.waiting.has(session.id) && this.lineFor(session, holders)) {
      this.wait(session);
      return false;
    }
    if (!this.canTake(session, holders)) {
      this.wait(session);
      return false;
    }
    this.reserved.add(session.id);
    this.waiting.delete(session.id);
    this.clearWaiting(session);
    return true;
  }

  /** A turn ended (or its start did): free what it held and serve the line again. */
  release(sessionId: string): void {
    this.reserved.delete(sessionId);
    this.pump();
  }

  /** Why the session waits, as written on it. */
  reason(sessionId: string): string {
    return (
      this.deps.repo.find(sessionId)?.session.workspace?.waiting?.reason ??
      "Waiting for a free turn slot."
    );
  }

  /** Drop the session's wait (its queued message was deleted, or nothing is left to start). */
  forget(sessionId: string): void {
    this.waiting.delete(sessionId);
    const session = this.deps.repo.find(sessionId)?.session;
    if (session) this.clearWaiting(session);
  }

  /** Drop waiters with nothing left to serve: a rejected turn or a deleted message. */
  private prune(asking?: string): void {
    const hasWork = this.deps.hasWork;
    if (!hasWork) return;
    for (const id of [...this.waiting.keys()])
      if (id !== asking && hasWork(id) === false) this.forget(id);
  }

  /** Serve waiting turns, oldest first, while slots are free. */
  pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      this.prune();
      if (this.deps.pressure?.()) {
        this.rewriteReasons();
        return;
      }
      for (const id of [...this.waiting.keys()]) {
        if (!this.waiting.has(id)) continue;
        const session = this.deps.repo.find(id)?.session;
        if (!session || !resumable(session)) {
          this.forget(id);
          continue;
        }
        if (!this.canTake(session, this.holders())) continue;
        this.deps.onSlot(id);
      }
      this.rewriteReasons();
    } finally {
      this.pumping = false;
    }
  }

  /** Put the line back from the sessions a restart left waiting. */
  private restore(): void {
    const waiting = this.deps.repo
      .waitingForTurn()
      .sort((a, b) =>
        (a.workspace?.waiting?.since ?? a.updatedAt).localeCompare(
          b.workspace?.waiting?.since ?? b.updatedAt,
        ),
      );
    for (const session of waiting) {
      this.waiting.set(session.id, {
        projectId: session.projectId,
        since: session.workspace?.waiting?.since ?? session.updatedAt,
        reason: session.workspace?.waiting?.reason,
      });
    }
  }

  /** Sessions holding a slot now: turns in the database plus starts on their way. */
  private holders(): Holders {
    const out: Holders = new Map();
    for (const session of this.deps.repo.inTurn()) {
      out.set(session.id, holderOf(session));
    }
    for (const id of this.reserved) {
      if (out.has(id)) continue;
      const session = this.deps.repo.find(id)?.session;
      if (session) out.set(id, holderOf(session));
    }
    return out;
  }

  /** Whether anyone waits ahead of a new turn: a turn its own service holds back doesn't count. */
  private lineFor(session: Session, holders: Holders): boolean {
    for (const id of this.waiting.keys()) {
      // This session is already in its rightful place: only earlier waiters can keep it back.
      if (id === session.id) return false;
      const waiter = this.deps.repo.find(id)?.session;
      if (!waiter || this.serviceHasRoom(waiter, holders)) return true;
      if (serviceOf(waiter) === serviceOf(session)) return true;
    }
    return false;
  }

  /** Whether the session may take a slot now, by limit, service, memory and project fairness. */
  private canTake(session: Session, holders: Holders): boolean {
    const limit = this.limit();
    if (holders.size >= limit) return false;
    if (!this.serviceHasRoom(session, holders)) return false;
    if (!memoryAllowsTurn(this.machine, holders.size)) return false;
    const mine = [...holders.values()].filter((h) => h.projectId === session.projectId).length;
    // A project holding a slot may not take every one while another project waits.
    if (mine > 0 && mine + 1 >= limit) {
      const otherWaiting = [...this.waiting].some(([id, w]) => {
        if (w.projectId === session.projectId) return false;
        const waiter = this.deps.repo.find(id)?.session;
        return !waiter || this.serviceHasRoom(waiter, holders);
      });
      if (otherWaiting) return false;
    }
    return true;
  }

  /**
   * Turns the session's service takes at once, if it has a limit of its own. Never below one:
   * a first freecode turn is what opens the app and says how to start a chat there.
   */
  private serviceMax(session: Session): number | undefined {
    const service = serviceOf(session);
    if (service && !service.startsWith(FREECODE)) return SERVICE_TURN_LIMITS[service];
    const parallel = service ? this.deps.parallelTurns?.(session) : undefined;
    return parallel === undefined ? undefined : Math.max(1, parallel);
  }

  private serviceHasRoom(session: Session, holders: Holders): boolean {
    const max = this.serviceMax(session);
    if (max === undefined) return true;
    const service = serviceOf(session);
    return [...holders.values()].filter((h) => h.service === service).length < max;
  }

  private wait(session: Session): void {
    if (session.workspace?.waiting?.login) return;
    if (!this.waiting.has(session.id)) {
      this.waiting.set(session.id, {
        projectId: session.projectId,
        since: new Date().toISOString(),
      });
    }
    this.writeWaiting(session);
  }

  /** Write the wait (why, place, when it began) on the session, if it changed. */
  private writeWaiting(session: Session): void {
    const waiter = this.waiting.get(session.id);
    if (!waiter) return;
    const place = [...this.waiting.keys()].indexOf(session.id) + 1;
    const limit = this.limit();
    const automatic = this.deps.settings.get().sessions.maxActiveTurns === "auto";
    const max = this.serviceMax(session);
    const full = max !== undefined && !this.serviceHasRoom(session, this.holders());
    const name = SERVICE_NAMES[serviceOf(session) ?? ""] ?? "freecode chat";
    const pressure = this.deps.pressure?.();
    const reason = pressure
      ? `Waiting for machine capacity: ${machinePressureMessage(pressure)}. Place ${place} of ${this.waiting.size}.`
      : full
        ? `Waiting for a free ${name} (${max} at a time). Other agents can go first.`
        : `Waiting for a turn slot (${limit} at a time${automatic ? ", Automatic" : ""}): ` +
          `place ${place} of ${this.waiting.size}.`;
    if (waiter.reason === reason && session.workspace?.waiting?.kind === "turn") return;
    waiter.reason = reason;
    this.deps.repo.update(session.id, (s) => ({
      ...s,
      workspace: {
        ...s.workspace,
        waiting: {
          reason,
          retryAt: new Date(Date.now() + (this.deps.retryMs ?? 30_000)).toISOString(),
          kind: "turn",
          since: waiter.since,
        },
      },
    }));
  }

  /** Take a turn's wait off the session, leaving any other kind of wait. */
  private clearWaiting(session: Session): void {
    if (session.workspace?.waiting?.kind !== "turn") return;
    this.deps.repo.update(session.id, (s) =>
      s.workspace?.waiting?.kind === "turn"
        ? { ...s, workspace: { ...s.workspace, waiting: undefined } }
        : s,
    );
  }

  /** Refresh every place in line (one admitted shifts those behind it). */
  private rewriteReasons(): void {
    for (const id of [...this.waiting.keys()]) {
      const session = this.deps.repo.find(id)?.session;
      if (!session) {
        this.waiting.delete(id);
        continue;
      }
      this.writeWaiting(session);
    }
  }
}

type Holders = Map<string, { projectId: string | null; service: string | null }>;

const FREECODE = "freecode:";

const SERVICE_NAMES: Readonly<Record<string, string>> = {
  freepi: "Freepi turn",
  freebuff: "Freebuff turn",
  capy: "Capy turn",
};

/** The service with a turn limit of its own that runs this session's model, if any. */
function serviceOf(session: Pick<Session, "provider" | "model">): string | null {
  // Each freecode chat listens for one model, so each model has its own limit.
  if (session.provider === "freecode") return `${FREECODE}${session.model ?? ""}`;
  if (session.provider in SERVICE_TURN_LIMITS) return session.provider;
  const service = session.model ? subProviderOf(session.model) : null;
  return service && service in SERVICE_TURN_LIMITS ? service : null;
}

const holderOf = (session: Session) => ({
  projectId: session.projectId,
  service: serviceOf(session),
});

/** Whether a held turn can still resume: not archived, and in a status that starts or waits for one. */
function resumable(session: Session): boolean {
  return !session.archivedAt && !session.workspace?.paused && RESUMABLE.has(session.status);
}
