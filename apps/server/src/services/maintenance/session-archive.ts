import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import type { Item } from "@codeden/contracts";
import { retryOnDatabaseBusy } from "../../db/busy";
import type { Db } from "../../db/client";
import { indexItem } from "../search/index-writer";
import type { RequestPace } from "./request-pace";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Archived sessions older than this are compacted out of the database (#640). */
export const ARCHIVE_RETENTION_MS = 30 * DAY_MS;
const DEFAULT_BATCH = 250;
const DEFAULT_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 15_000;
const ARCHIVE_VERSION = 1;

export interface SessionArchiveOptions {
  archivesDir: string;
  /** How long a session must have been archived before its transcript is compacted. */
  retentionMs?: number;
  /** Rows read or written per transaction while archiving or restoring. */
  batchSize?: number;
  intervalMs?: number;
  initialDelayMs?: number;
  now?: () => number;
  /** Background compaction waits for a quiet gap between batches; restores never wait on it. */
  pace?: RequestPace;
  log?: (message: string) => void;
}

export interface ArchiveRunResult {
  compacted: number;
  items: number;
  events: number;
}

interface CandidateRow {
  id: string;
}

interface SessionArchiveRow {
  archived_at: string | null;
}

interface ItemArchiveRow {
  rowid: number;
  id: string;
  thread_id: string;
  turn_id: string;
  position: number;
  kind: string;
  status: string;
  data: string;
  created_at: string;
  updated_at: string;
}

interface EventArchiveRow {
  seq: number;
  type: string;
  payload: string;
  ts: string;
}

type ArchiveRecord =
  | {
      record: "header";
      version: number;
      sessionId: string;
      archivedAt: string | null;
    }
  | ({ record: "item" } & ItemArchiveRow)
  | ({ record: "event" } & EventArchiveRow);

/**
 * Cold storage for old archived sessions (#640): their transcript items and event rows move into
 * a gzip NDJSON file under the home's `archives` folder, and the database rows (including the
 * derived search index) are deleted in bounded batches. The session, threads, turns and artifact
 * rows stay. Reading or unarchiving a compacted session restores those rows from the file first,
 * rebuilds its search rows, and removes the file only after the restore committed. Open and
 * recently archived sessions are never touched.
 */
export class SessionArchive {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private tail: Promise<void> = Promise.resolve();
  private readonly compacting = new Set<string>();
  private readonly restoreWanted = new Set<string>();
  private stopped = false;
  private readonly retentionMs: number;
  private readonly batchSize: number;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    private readonly opts: SessionArchiveOptions,
  ) {
    this.retentionMs = opts.retentionMs ?? ARCHIVE_RETENTION_MS;
    this.batchSize = opts.batchSize ?? DEFAULT_BATCH;
    this.intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.initialDelayMs = opts.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.now = opts.now ?? Date.now;
  }

  /** Start the periodic background pass (once). */
  start(): void {
    if (this.timer) return;
    const timer = setTimeout(() => {
      this.timer = undefined;
      this.trigger();
      this.schedule();
    }, this.initialDelayMs);
    timer.unref?.();
    this.timer = timer;
  }

  /** Stop scheduling and wait for a pass already in progress. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
    await this.tail;
  }

  /** Whether `sessionId` currently has a cold archive file waiting to be restored. */
  hasArchive(sessionId: string): boolean {
    return existsSync(this.archiveFile(sessionId));
  }

  /** Archive path for a session; base64url keeps every id a safe single file name. */
  archiveFile(sessionId: string): string {
    return join(
      this.opts.archivesDir,
      `${Buffer.from(sessionId, "utf8").toString("base64url")}.ndjson.gz`,
    );
  }

  /**
   * Compact every archived session older than the retention cutoff that still has rows in the
   * database. Returns how many sessions and rows were compacted. Safe to call periodically.
   */
  async runOnce(nowMs = this.now()): Promise<ArchiveRunResult> {
    const cutoff = new Date(nowMs - this.retentionMs).toISOString();
    const candidates = this.db.$client
      .prepare(
        `SELECT s.id AS id FROM sessions s
         WHERE s.archived_at IS NOT NULL AND s.archived_at <= ?
           AND (EXISTS (SELECT 1 FROM items WHERE items.session_id = s.id)
             OR EXISTS (SELECT 1 FROM events WHERE events.session_id = s.id))
         ORDER BY s.archived_at ASC`,
      )
      .all(cutoff) as unknown as CandidateRow[];
    const result: ArchiveRunResult = { compacted: 0, items: 0, events: 0 };
    for (const { id } of candidates) {
      if (this.stopped || this.restoreWanted.has(id)) continue;
      await this.opts.pace?.waitForQuiet();
      await yieldToLoop();
      const done = await this.compactSession(id, cutoff);
      if (!done) continue;
      result.compacted++;
      result.items += done.items;
      result.events += done.events;
    }
    return result;
  }

  /**
   * Restore a cold-archived session's items/events before a read or unarchive. Returns true when
   * a file was restored (or a concurrent compaction was stopped so the rows are already present).
   * Safe to call for every session: sessions without an archive return immediately.
   */
  async restore(sessionId: string): Promise<boolean> {
    if (!this.hasArchive(sessionId) && !this.compacting.has(sessionId)) return false;
    this.restoreWanted.add(sessionId);
    try {
      return await this.withLock(async () => {
        if (!this.hasArchive(sessionId)) return false;
        await this.restoreFile(sessionId);
        rmSync(this.archiveFile(sessionId), { force: true });
        this.opts.log?.(`archive: restored session ${sessionId} from cold storage`);
        return true;
      });
    } finally {
      this.restoreWanted.delete(sessionId);
    }
  }

  private schedule(): void {
    if (this.stopped || this.timer) return;
    const timer = setInterval(() => this.trigger(), this.intervalMs);
    timer.unref?.();
    this.timer = timer;
  }

  private trigger(): void {
    if (this.stopped || this.running) return;
    this.running = this.runOnce()
      .then((result) => {
        if (result.compacted > 0) {
          this.opts.log?.(
            `archive: compacted ${result.compacted} archived sessions (${result.items} items, ${result.events} events)`,
          );
        }
      })
      .catch((error: unknown) => {
        this.opts.log?.(`archive: cold storage pass failed: ${String(error)}`);
      })
      .finally(() => {
        this.running = undefined;
      });
  }

  private async compactSession(
    sessionId: string,
    cutoff: string,
  ): Promise<{ items: number; events: number } | null> {
    return this.withLock(async () => {
      if (!this.eligible(sessionId, cutoff)) return null;
      const file = this.archiveFile(sessionId);
      this.compacting.add(sessionId);
      let created = false;
      let deleting = false;
      try {
        if (!existsSync(file)) {
          const state = { interrupted: false };
          try {
            await this.writeArchive(sessionId, file, state);
          } catch (error) {
            if (!state.interrupted) throw error;
            return null;
          }
          if (state.interrupted) return null;
          created = true;
        }
        deleting = true;
        const deleted = await this.deleteRows(sessionId, cutoff);
        if (deleted.aborted) {
          // A restore request or shutdown interrupts deletion: keep the complete archive for the
          // reader to restore. If the session stopped being eligible (unarchived), put the rows
          // back now and drop the archive.
          if (!this.restoreWanted.has(sessionId) && !this.stopped && existsSync(file)) {
            await this.restoreFile(sessionId);
            rmSync(file, { force: true });
          }
          return null;
        }
        if (deleted.items === 0 && deleted.events === 0) {
          if (created) rmSync(file, { force: true });
          return null;
        }
        return { items: deleted.items, events: deleted.events };
      } catch (error) {
        // Once rows may have been deleted the archive must stay for recovery; only an archive
        // that failed before any deletion is safe to discard.
        if (created && !deleting) rmSync(file, { force: true });
        throw error;
      } finally {
        this.compacting.delete(sessionId);
      }
    });
  }

  private eligible(sessionId: string, cutoff: string): boolean {
    const row = this.db.$client
      .prepare("SELECT archived_at FROM sessions WHERE id = ?")
      .get(sessionId) as unknown as SessionArchiveRow | undefined;
    return !!row?.archived_at && row.archived_at <= cutoff;
  }

  private async writeArchive(
    sessionId: string,
    file: string,
    state: { interrupted: boolean },
  ): Promise<void> {
    mkdirSync(this.opts.archivesDir, { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      await pipeline(
        Readable.from(this.archiveLines(sessionId, state)),
        createGzip({ level: 6 }),
        createWriteStream(temp),
      );
      if (state.interrupted) {
        rmSync(temp, { force: true });
        return;
      }
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  private async *archiveLines(
    sessionId: string,
    state: { interrupted: boolean },
  ): AsyncGenerator<string> {
    const session = this.db.$client
      .prepare("SELECT archived_at FROM sessions WHERE id = ?")
      .get(sessionId) as unknown as SessionArchiveRow | undefined;
    yield `${JSON.stringify({
      record: "header",
      version: ARCHIVE_VERSION,
      sessionId,
      archivedAt: session?.archived_at ?? null,
    } satisfies ArchiveRecord)}\n`;

    const itemsStmt = this.db.$client.prepare(
      `SELECT rowid AS rowid, id, thread_id, turn_id, position, kind, status, data, created_at, updated_at
       FROM items WHERE session_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`,
    );
    let afterRowid = 0;
    for (;;) {
      if (this.shouldInterruptArchive(sessionId)) {
        state.interrupted = true;
        throw new Error("archive interrupted");
      }
      await this.opts.pace?.waitForQuiet();
      const rows = itemsStmt.all(
        sessionId,
        afterRowid,
        this.batchSize,
      ) as unknown as ItemArchiveRow[];
      if (rows.length === 0) break;
      for (const row of rows) {
        afterRowid = row.rowid;
        yield `${JSON.stringify({ record: "item", ...row } satisfies ArchiveRecord)}\n`;
      }
      await yieldToLoop();
    }

    const eventsStmt = this.db.$client.prepare(
      `SELECT seq, type, payload, ts FROM events
       WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
    );
    let afterSeq = 0;
    for (;;) {
      if (this.shouldInterruptArchive(sessionId)) {
        state.interrupted = true;
        throw new Error("archive interrupted");
      }
      await this.opts.pace?.waitForQuiet();
      const rows = eventsStmt.all(
        sessionId,
        afterSeq,
        this.batchSize,
      ) as unknown as EventArchiveRow[];
      if (rows.length === 0) break;
      for (const row of rows) {
        afterSeq = row.seq;
        yield `${JSON.stringify({ record: "event", ...row } satisfies ArchiveRecord)}\n`;
      }
      await yieldToLoop();
    }
  }

  private shouldInterruptArchive(sessionId: string): boolean {
    return this.stopped || this.restoreWanted.has(sessionId);
  }

  private async deleteRows(
    sessionId: string,
    cutoff: string,
  ): Promise<{ items: number; events: number; aborted: boolean }> {
    let items = 0;
    let events = 0;
    let aborted = false;
    const steps: Array<{ sql: string; add: (n: number) => void }> = [
      {
        sql: "DELETE FROM item_search WHERE id IN (SELECT id FROM item_search WHERE session_id = ? LIMIT ?)",
        add: () => {},
      },
      {
        sql: "DELETE FROM items WHERE rowid IN (SELECT rowid FROM items WHERE session_id = ? LIMIT ?)",
        add: (n) => {
          items += n;
        },
      },
      {
        sql: "DELETE FROM events WHERE seq IN (SELECT seq FROM events WHERE session_id = ? LIMIT ?)",
        add: (n) => {
          events += n;
        },
      },
    ];
    for (const step of steps) {
      const stmt = this.db.$client.prepare(step.sql);
      for (;;) {
        if (
          this.stopped ||
          this.restoreWanted.has(sessionId) ||
          !this.eligible(sessionId, cutoff)
        ) {
          aborted = true;
          break;
        }
        await this.opts.pace?.waitForQuiet();
        const changes = retryOnDatabaseBusy(() =>
          Number(stmt.run(sessionId, this.batchSize).changes),
        );
        step.add(changes);
        if (changes < this.batchSize) break;
        await yieldToLoop();
      }
      if (aborted) break;
    }
    return { items, events, aborted };
  }

  private async restoreFile(sessionId: string): Promise<void> {
    const file = this.archiveFile(sessionId);
    const input = createReadStream(file).pipe(createGunzip());
    const lines = createInterface({ input, crlfDelay: Infinity });
    const insertItem = this.db.$client.prepare(
      `INSERT INTO items (session_id, id, thread_id, turn_id, position, kind, status, data, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, id) DO NOTHING`,
    );
    const insertEvent = this.db.$client.prepare(
      `INSERT INTO events (seq, session_id, type, payload, ts)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(seq) DO NOTHING`,
    );
    let headerSeen = false;
    let pendingItems: ItemArchiveRow[] = [];
    let pendingEvents: EventArchiveRow[] = [];

    const flush = async (): Promise<void> => {
      if (pendingItems.length === 0 && pendingEvents.length === 0) return;
      const itemBatch = pendingItems;
      const eventBatch = pendingEvents;
      pendingItems = [];
      pendingEvents = [];
      retryOnDatabaseBusy(() =>
        this.db.transaction((tx) => {
          for (const row of itemBatch) {
            insertItem.run(
              sessionId,
              row.id,
              row.thread_id,
              row.turn_id,
              row.position,
              row.kind,
              row.status,
              row.data,
              row.created_at,
              row.updated_at,
            );
            try {
              indexItem(tx, sessionId, JSON.parse(row.data) as Item);
            } catch {
              // A row older builds wrote may not match today's item shape; it still shows in the
              // transcript, just as the backfill leaves it unindexed.
            }
          }
          for (const row of eventBatch) {
            insertEvent.run(row.seq, sessionId, row.type, row.payload, row.ts);
          }
        }),
      );
      await yieldToLoop();
    };

    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        const record = JSON.parse(line) as ArchiveRecord;
        if (record.record === "header") {
          if (headerSeen) throw new Error("archive has more than one header");
          if (record.version !== ARCHIVE_VERSION) {
            throw new Error(`unsupported archive version ${record.version}`);
          }
          if (record.sessionId !== sessionId) {
            throw new Error("archive belongs to another session");
          }
          headerSeen = true;
          continue;
        }
        if (!headerSeen) throw new Error("archive is missing its header");
        if (record.record === "item") pendingItems.push(record);
        else if (record.record === "event") pendingEvents.push(record);
        if (pendingItems.length + pendingEvents.length >= this.batchSize) await flush();
      }
      if (!headerSeen) throw new Error("archive is missing its header");
      await flush();
    } finally {
      lines.close();
      input.destroy();
    }
  }

  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

function yieldToLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}
