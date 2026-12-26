import {
  type AgentEventOf,
  agentEventToNewEvent,
  LOOP_MAX_AGE_MS,
  type Project,
  type RawEventEnvelope,
  type Session,
  type SessionLoop,
  StartLoopRequest,
  type UserInput,
} from "@codeden/contracts";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { items, sessions, turns } from "../../db/schema";
import { turnsNewestFirst } from "../../db/turn-order";
import type { EventStore } from "../../events/store";
import { conflict, errorMessage } from "../errors";
import type { SessionRepo, StoredStartMeta } from "./repo";

export interface SessionLoopsDeps {
  db: Db;
  store: EventStore;
  repo: SessionRepo;
  project: (projectId: string) => Project | undefined;
  /** The global kill switch. */
  globalStop: () => boolean;
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  hasPendingMessage: (sessionId: string) => boolean;
  overBudget: (session: Session) => Promise<string | null>;
  checksRunning: (sessionId: string) => boolean;
  now?: () => Date;
  log?: (message: string) => void;
}

/** Statuses a new turn can start in without interrupting or restarting anything. */
const READY = new Set<Session["status"]>(["idle", "completed", "interrupted"]);

/**
 * `/loop`: one repeating prompt per session, kept in the session's start metadata and ticked by
 * the automations scheduler. The next run counts from the end of the previous turn, and a run
 * that cannot go now simply waits, so runs never pile up.
 */
export class SessionLoops {
  private readonly sending = new Set<string>();
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly deps: SessionLoopsDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  start(): void {
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
    // Runs missed while CodeDen was off are dropped: every loop waits a full interval again.
    const now = this.now().getTime();
    for (const [id, loop] of this.all()) {
      if (Date.parse(loop.nextRunAt) <= now) this.save(id, this.after(loop));
    }
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  get(sessionId: string): SessionLoop | null {
    return this.deps.repo.find(sessionId)?.startMeta?.loop ?? null;
  }

  /** Start (or replace) the session's loop; the first run goes as soon as the session can take it. */
  async set(sessionId: string, request: StartLoopRequest): Promise<SessionLoop> {
    const session = this.deps.repo.get(sessionId);
    if (session.archivedAt || session.status === "stopped") {
      throw conflict("Send a message to resume this session first", "loop_session_ended");
    }
    const { prompt, intervalMin, maxRuns } = StartLoopRequest.parse(request);
    const at = this.now().toISOString();
    const loop = { prompt, intervalMin, maxRuns, runs: 0, startedAt: at, nextRunAt: at };
    this.save(sessionId, loop);
    try {
      await this.run(sessionId, loop);
    } catch (error) {
      // The caller is told it failed, so nothing may keep repeating behind it.
      this.save(sessionId, undefined);
      throw error;
    }
    return this.get(sessionId) ?? loop;
  }

  /** End the loop, saying why in the thread; false when there was none. */
  end(sessionId: string, reason: string): boolean {
    const loop = this.get(sessionId);
    if (!loop) return false;
    this.save(sessionId, undefined);
    this.note(
      sessionId,
      `Repeat ended after ${loop.runs} run${loop.runs === 1 ? "" : "s"}: ${reason}.`,
    );
    return true;
  }

  async tick(): Promise<void> {
    for (const [id, loop] of this.all()) {
      try {
        await this.run(id, loop);
      } catch (error) {
        this.deps.log?.(`loop for ${id}: ${errorMessage(error)}`);
      }
    }
  }

  private async run(id: string, loop: SessionLoop): Promise<void> {
    if (this.sending.has(id)) return;
    const session = this.deps.repo.find(id)?.session;
    if (!session) return;
    const now = this.now().getTime();
    if (session.archivedAt) return void this.end(id, "the session was archived");
    if (session.status === "stopped") return void this.end(id, "the session was stopped");
    if (now - Date.parse(loop.startedAt) >= LOOP_MAX_AGE_MS) {
      return void this.end(id, "24 hours passed");
    }
    if (Date.parse(loop.nextRunAt) > now) return;
    if (loop.runs >= loop.maxRuns)
      return void this.end(id, "it reached its maximum number of runs");
    this.sending.add(id);
    try {
      if ((await this.deps.overBudget(session)) || !this.canSend(id)) return;
      // Counted before the send, so a restart in between cannot send it twice.
      this.save(id, { ...this.after(loop), runs: loop.runs + 1 });
      try {
        await this.deps.send(id, {
          text: `${loop.prompt}\n\n(Repeats every ${loop.intervalMin} min. When nothing is left to do, call end_loop.)`,
          attachments: [],
          from: "codeden",
        });
      } catch (error) {
        const current = this.get(id);
        if (current) this.save(id, { ...current, runs: loop.runs });
        throw error;
      }
    } finally {
      this.sending.delete(id);
    }
  }

  /** Read again right before sending: the budget check yields. */
  private canSend(id: string): boolean {
    const session = this.deps.repo.find(id)?.session;
    if (!session || !this.get(id) || session.archivedAt || session.limited) return false;
    if (!READY.has(session.status) || session.goal?.state === "verifying") return false;
    if (this.deps.hasPendingMessage(id) || this.deps.checksRunning(id)) return false;
    if (this.deps.globalStop()) return false;
    if (session.projectId && this.deps.project(session.projectId)?.killSwitch) return false;
    return !this.deps.db
      .select({ id: items.id })
      .from(items)
      .where(
        and(
          eq(items.sessionId, id),
          inArray(items.kind, ["approval_request", "user_question"]),
          eq(items.status, "in_progress"),
        ),
      )
      .get();
  }

  private after(loop: SessionLoop): SessionLoop {
    const next = this.now().getTime() + loop.intervalMin * 60_000;
    return { ...loop, nextRunAt: new Date(next).toISOString() };
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId || e.type !== "agent.turn.completed") continue;
      const id = e.sessionId;
      const { threadId } = e.payload as AgentEventOf<"turn.completed">;
      setImmediate(() => {
        const loop = this.get(id);
        if (loop && this.deps.repo.find(id)?.session.rootThreadId === threadId) {
          this.save(id, this.after(loop));
        }
      });
    }
  }

  private all(): [string, SessionLoop][] {
    return this.deps.db
      .select({ id: sessions.id, meta: sessions.startMeta })
      .from(sessions)
      .where(sql`json_extract(${sessions.startMeta}, '$.loop') is not null`)
      .all()
      .flatMap((row) => (row.meta?.loop ? [[row.id, row.meta.loop]] : []));
  }

  private save(id: string, loop: SessionLoop | undefined): void {
    this.deps.repo.setStartMeta(id, (meta) => {
      const { loop: _old, ...rest } = (meta ?? {}) as StoredStartMeta;
      return loop ? { ...rest, loop } : rest;
    });
  }

  private note(sessionId: string, message: string): void {
    const threadId = this.deps.repo.find(sessionId)?.session.rootThreadId;
    if (!threadId) return;
    const turn = this.deps.db
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.threadId, threadId)))
      .orderBy(...turnsNewestFirst)
      .limit(1)
      .get();
    if (!turn) return;
    this.deps.store.append([
      agentEventToNewEvent(sessionId, {
        type: "item.completed",
        threadId,
        turnId: turn.id,
        item: {
          id: `loop-end-${turn.id}-${this.now().getTime().toString(36)}`,
          kind: "notice",
          status: "completed",
          level: "info",
          code: "loop",
          message,
        },
      }),
    ]);
  }
}
