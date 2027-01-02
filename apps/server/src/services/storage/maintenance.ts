import { and, gt, inArray, lt, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events } from "../../db/schema";
import { CHAT_EVENT_TYPES, REDUNDANT_EVENT_TYPES } from "./event-tiers";

export interface CompactOptions {
  /** Compact events with `ts` older than this ISO instant. */
  before: string;
  includeChatHistory?: boolean;
  dryRun?: boolean;
}

export interface PruneOptions {
  /** Delete events with `ts` older than this ISO instant. */
  before: string;
  includeChatHistory?: boolean;
  dryRun?: boolean;
}

export interface EventTypeChange {
  events: number;
  bytesBefore: number;
  bytesAfter: number;
}

export interface StorageChangeReport {
  /** Per event type. */
  compacted: Record<string, EventTypeChange>;
  /** Per event type, rows deleted. */
  pruned: Record<string, number>;
  /** Rows touched in total. */
  events: number;
  /** Sum of payload bytes of the rows before. */
  bytesBefore: number;
  /** Sum of payload bytes of the rows after (0 for pruned rows). */
  bytesAfter: number;
  dryRun: boolean;
  durationMs: number;
}

/** Rows one maintenance transaction reads and rewrites. */
export const MAINTENANCE_BATCH = 5_000;

interface BatchRow {
  seq: number;
  type: string;
  bytes: number;
}

interface TypeTotals {
  type: string;
  events: number;
  bytesBefore: number;
  bytesAfter: number;
}

/** The payload an old event is reduced to. */
function stub(bytes: number): { compacted: true; bytes: number } {
  return { compacted: true, bytes };
}

/**
 * Replaces the payloads of old redundant events with a stub, so the row stays in the log
 * (same seq, ts, type, session_id) but stops holding history the projections already store.
 * Already-compacted rows are skipped; batches commit one at a time so a large database never
 * needs one giant transaction. Never touches a type outside the selected tiers.
 */
export function compactEvents(db: Db, opts: CompactOptions): StorageChangeReport {
  const started = Date.now();
  const dryRun = opts.dryRun === true;
  const report = emptyReport(dryRun);
  const types = selectedTypes(opts.includeChatHistory);
  if (types.length === 0) return finish(report, started);
  if (dryRun) {
    for (const row of compactPreview(db, types, opts.before)) addCompactedTotals(report, row);
    return finish(report, started);
  }
  // The cursor moves the scan forward instead of starting over for every batch, and the whole
  // batch is rewritten by one statement: `length(payload)` is read before its row changes.
  let after = 0;
  for (;;) {
    const rows = db.transaction((tx) => {
      const batch = tx
        .select({
          seq: events.seq,
          type: events.type,
          bytes: sql<number>`length(${events.payload})`,
        })
        .from(events)
        .where(and(gt(events.seq, after), compactable(types, opts.before)))
        .orderBy(events.seq)
        .limit(MAINTENANCE_BATCH)
        .all();
      const last = batch.at(-1);
      if (!last) return batch;
      tx.update(events)
        .set({
          payload: sql`json_object('compacted', json('true'), 'bytes', length(${events.payload}))`,
        })
        .where(
          and(gt(events.seq, after), lte(events.seq, last.seq), compactable(types, opts.before)),
        )
        .run();
      return batch;
    });
    const last = rows.at(-1);
    if (!last) break;
    after = last.seq;
    for (const row of rows) addCompactedRow(report, row);
  }
  return finish(report, started);
}

/**
 * Deletes old events of the selected tiers in batches. Chat events are only deleted when the
 * caller includes them; every other type is left alone.
 */
export function pruneEvents(db: Db, opts: PruneOptions): StorageChangeReport {
  const started = Date.now();
  const dryRun = opts.dryRun === true;
  const report = emptyReport(dryRun);
  const types = selectedTypes(opts.includeChatHistory);
  if (types.length === 0) return finish(report, started);
  if (dryRun) {
    for (const row of prunePreview(db, types, opts.before)) addPrunedTotals(report, row);
    return finish(report, started);
  }
  let after = 0;
  for (;;) {
    const batch = db.transaction((tx) => {
      const rows = tx
        .select({
          seq: events.seq,
          type: events.type,
          bytes: sql<number>`length(${events.payload})`,
        })
        .from(events)
        .where(and(gt(events.seq, after), pruneable(types, opts.before)))
        .orderBy(events.seq)
        .limit(MAINTENANCE_BATCH)
        .all();
      const last = rows.at(-1);
      if (!last) return rows;
      // Ordered by seq, so every matching row up to the batch's last seq is in the batch.
      tx.delete(events)
        .where(and(gt(events.seq, after), lte(events.seq, last.seq), pruneable(types, opts.before)))
        .run();
      return rows;
    });
    const last = batch.at(-1);
    if (!last) break;
    after = last.seq;
    for (const row of batch) addPrunedRow(report, row);
  }
  return finish(report, started);
}

/** Event types the tiers let maintenance touch. */
function selectedTypes(includeChatHistory: boolean | undefined): string[] {
  return includeChatHistory
    ? [...REDUNDANT_EVENT_TYPES, ...CHAT_EVENT_TYPES]
    : [...REDUNDANT_EVENT_TYPES];
}

/** Old rows of the selected types whose payload is not a compaction stub yet. */
function compactable(types: string[], before: string) {
  return and(
    inArray(events.type, types),
    lt(events.ts, before),
    sql`json_extract(${events.payload}, '$.compacted') is null`,
  );
}

/** Old rows of the selected types, prunable whatever their payload. */
function pruneable(types: string[], before: string) {
  return and(inArray(events.type, types), lt(events.ts, before));
}

/** What compaction would touch, per type, without reading row by row. */
function compactPreview(db: Db, types: string[], before: string): TypeTotals[] {
  return db
    .select({
      type: events.type,
      events: sql<number>`count(*)`,
      bytesBefore: sql<number>`sum(length(${events.payload}))`,
      bytesAfter: sql<number>`sum(length('{"compacted":true,"bytes":' || length(${events.payload}) || '}'))`,
    })
    .from(events)
    .where(compactable(types, before))
    .groupBy(events.type)
    .all();
}

/** What pruning would delete, per type, without reading row by row. */
function prunePreview(db: Db, types: string[], before: string): TypeTotals[] {
  return db
    .select({
      type: events.type,
      events: sql<number>`count(*)`,
      bytesBefore: sql<number>`sum(length(${events.payload}))`,
      bytesAfter: sql<number>`0`,
    })
    .from(events)
    .where(pruneable(types, before))
    .groupBy(events.type)
    .all();
}

function emptyReport(dryRun: boolean): StorageChangeReport {
  return {
    compacted: {},
    pruned: {},
    events: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    dryRun,
    durationMs: 0,
  };
}

function addCompactedRow(report: StorageChangeReport, row: BatchRow): void {
  addCompactedTotals(report, {
    type: row.type,
    events: 1,
    bytesBefore: row.bytes,
    bytesAfter: JSON.stringify(stub(row.bytes)).length,
  });
}

function addCompactedTotals(report: StorageChangeReport, row: TypeTotals): void {
  let change = report.compacted[row.type];
  if (!change) {
    change = { events: 0, bytesBefore: 0, bytesAfter: 0 };
    report.compacted[row.type] = change;
  }
  change.events += row.events;
  change.bytesBefore += row.bytesBefore;
  change.bytesAfter += row.bytesAfter;
  report.events += row.events;
  report.bytesBefore += row.bytesBefore;
  report.bytesAfter += row.bytesAfter;
}

function addPrunedRow(report: StorageChangeReport, row: BatchRow): void {
  addPrunedTotals(report, {
    type: row.type,
    events: 1,
    bytesBefore: row.bytes,
    bytesAfter: 0,
  });
}

function addPrunedTotals(report: StorageChangeReport, row: TypeTotals): void {
  report.pruned[row.type] = (report.pruned[row.type] ?? 0) + row.events;
  report.events += row.events;
  report.bytesBefore += row.bytesBefore;
}

function finish(report: StorageChangeReport, started: number): StorageChangeReport {
  report.durationMs = Date.now() - started;
  return report;
}
