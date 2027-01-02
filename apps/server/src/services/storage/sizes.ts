import { statSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { Db } from "../../db/client";

export interface ObjectSize {
  name: string;
  type: string;
  bytes: number;
  pages: number;
}

export interface EventTypeSize {
  type: string;
  rows: number;
  payloadBytes: number;
  maxPayloadBytes: number;
}

export interface DatabaseStats {
  fileBytes: number;
  pageSize: number;
  pageCount: number;
  freelistBytes: number;
  /** From `dbstat`, descending by bytes; empty when the SQLite build has no `dbstat`. */
  objects: ObjectSize[];
  /** The events table per type, descending by payloadBytes. */
  eventTypes: EventTypeSize[];
}

/** Sizes of one database: its file and free pages, its objects and its event payloads. */
export function databaseStats(db: Db): DatabaseStats {
  const pageSize = pragma(db, "page_size");
  const pageCount = pragma(db, "page_count");
  return {
    fileBytes: databaseFileBytes(db) || pageSize * pageCount,
    pageSize,
    pageCount,
    freelistBytes: pragma(db, "freelist_count") * pageSize,
    objects: objectSizes(db),
    eventTypes: eventTypeSizes(db),
  };
}

function pragma(db: Db, name: string): number {
  const row = db.$client.prepare(`PRAGMA ${name}`).get() as
    | Record<string, number | bigint>
    | undefined;
  return Number(row ? Object.values(row)[0] : 0);
}

function databaseFileBytes(db: Db): number {
  const rows = db.$client.prepare("PRAGMA database_list").all() as {
    name: string;
    file: string;
  }[];
  const file = rows.find((row) => row.name === "main")?.file;
  if (!file) return 0;
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

function objectSizes(db: Db): ObjectSize[] {
  try {
    const kinds = new Map(
      db
        .all<{ name: string; type: string }>(sql`select name, type from sqlite_master`)
        .map((row) => [row.name, row.type]),
    );
    const rows = db.all<{ name: string; bytes: number; pages: number }>(sql`
      select name, sum(pgsize) as bytes, count(*) as pages
      from dbstat group by name order by bytes desc`);
    return rows.map((row) => ({
      name: row.name,
      type: kinds.get(row.name) ?? "",
      bytes: Number(row.bytes),
      pages: Number(row.pages),
    }));
  } catch {
    // "no such table: dbstat": this SQLite build was compiled without DBSTAT.
    return [];
  }
}

function eventTypeSizes(db: Db): EventTypeSize[] {
  return db.all<EventTypeSize>(sql`
    select type, count(*) as rows, sum(length(payload)) as payloadBytes,
      max(length(payload)) as maxPayloadBytes
    from events group by type order by payloadBytes desc`);
}
