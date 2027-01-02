#!/usr/bin/env node
// Read-only storage report for a CodeDen database (evidence for the storage-upkeep PR).
// Usage: node scripts/db-report.mjs <db-file> [--json] [--sample <n>]
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const USAGE = "usage: node scripts/db-report.mjs <db-file> [--json] [--sample <n>]";
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
let file = null;
let json = false;
let sample = 100000;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--json") json = true;
  else if (arg === "--sample") {
    sample = Number(argv[++i]);
    if (!Number.isInteger(sample) || sample < 1) fail("--sample needs a positive integer");
  } else if (arg.startsWith("--")) fail(`unknown option ${arg}\n${USAGE}`);
  else if (file === null) file = arg;
  else fail(`unexpected argument ${arg}\n${USAGE}`);
}
if (!file) fail(USAGE);

let fileBytes;
try {
  fileBytes = statSync(file).size;
} catch (err) {
  fail(`cannot stat ${file}: ${err.message}`);
}

const db = new DatabaseSync(file, { readOnly: true });
const one = (sql, ...params) => db.prepare(sql).get(...params);
const all = (sql, ...params) => db.prepare(sql).all(...params);
const hasTable = (name) =>
  Boolean(one("select 1 as x from sqlite_master where type = 'table' and name = ?", name));
const round = (value, places) => Number(value.toFixed(places));
const SQL_BUSY_SESSION =
  "select session_id from events where session_id is not null group by session_id order by count(*) desc limit 1";
const SQL_BUSY_THREAD =
  "select session_id, thread_id from items group by session_id, thread_id order by count(*) desc limit 1";
const SQL_DBSTAT =
  "select name, sum(pgsize) as bytes, count(*) as pages from dbstat group by name order by bytes desc";

const pragma = (name) => one(`pragma ${name}`);
const pageSize = Number(pragma("page_size").page_size);
const pageCount = Number(pragma("page_count").page_count);
const freelistCount = Number(pragma("freelist_count").freelist_count);
const journalMode = String(pragma("journal_mode").journal_mode);

const objects = [];
let objectTotals = [];
let dbstatNote = null;
try {
  const rows = all(SQL_DBSTAT);
  const types = new Map(all("select name, type from sqlite_master").map((r) => [r.name, r.type]));
  const totals = new Map();
  for (const row of rows) {
    const type = types.get(row.name) ?? "internal";
    const bytes = Number(row.bytes);
    const pages = Number(row.pages);
    const total = totals.get(type) ?? { type, bytes: 0, pages: 0 };
    total.bytes += bytes;
    total.pages += pages;
    totals.set(type, total);
    if (objects.length < 40) objects.push({ name: row.name, type, bytes, pages });
  }
  objectTotals = [...totals.values()].sort((a, b) => b.bytes - a.bytes);
} catch (err) {
  dbstatNote = `dbstat unavailable (${err.message}); showing table row counts only`;
  for (const { name } of all("select name from sqlite_master where type = 'table' order by name")) {
    let rows = null;
    try {
      rows = Number(one(`select count(*) as n from "${name.replaceAll('"', '""')}"`).n);
    } catch {}
    objects.push({ name, type: "table", rows });
  }
}

const eventTypes = [];
const oversized = [];
const oversizedTotal = { rows: 0, bytes: 0 };
const duplicates = [];
const hasEvents = hasTable("events");
if (hasEvents) {
  const totalBytes = Number(one("select coalesce(sum(length(payload)), 0) as n from events").n);
  const rows = all(`select type, count(*) as rows, coalesce(sum(length(payload)), 0) as bytes,
      coalesce(max(length(payload)), 0) as max, coalesce(avg(length(payload)), 0) as avg
    from events group by type order by bytes desc limit 30`);
  for (const row of rows) {
    const payloadBytes = Number(row.bytes);
    const share = totalBytes > 0 ? round(payloadBytes / totalBytes, 4) : 0;
    const maxPayloadBytes = Number(row.max);
    const avgPayloadBytes = Math.round(Number(row.avg));
    eventTypes.push({
      type: row.type,
      rows: Number(row.rows),
      payloadBytes,
      maxPayloadBytes,
      avgPayloadBytes,
      share,
    });
  }
  for (const row of all(`select type, count(*) as rows, coalesce(sum(length(payload)), 0) as bytes
      from events where length(payload) > 32768 group by type order by bytes desc`)) {
    oversized.push({ type: row.type, rows: Number(row.rows), bytes: Number(row.bytes) });
  }
  oversizedTotal.rows = oversized.reduce((sum, o) => sum + o.rows, 0);
  oversizedTotal.bytes = oversized.reduce((sum, o) => sum + o.bytes, 0);
  for (const { type } of eventTypes.slice(0, 6)) {
    const rowsSampled = all("select payload from events where type = ? limit ?", type, sample);
    const seen = new Set();
    for (const row of rowsSampled) {
      const value = typeof row.payload === "string" ? row.payload : Buffer.from(row.payload);
      seen.add(createHash("sha256").update(value).digest("hex"));
    }
    const sampled = rowsSampled.length;
    const duplicateShare = sampled > 0 ? round((sampled - seen.size) / sampled, 4) : 0;
    duplicates.push({ type, sampled, distinct: seen.size, duplicateShare });
  }
}

const timeQuery = (name, fn) => {
  const times = [];
  try {
    for (let i = 0; i < 5; i++) {
      const started = performance.now();
      fn();
      times.push(performance.now() - started);
    }
  } catch (err) {
    return { name, ms: null, note: err.message };
  }
  times.sort((a, b) => a - b);
  return { name, ms: round(times[Math.floor(times.length / 2)], 2) };
};

const timings = [];
if (hasEvents) {
  const latest = db.prepare("select * from events order by seq desc limit 1000");
  timings.push(timeQuery("latest 1000 events (seq order)", () => latest.all()));
  const busy = one(SQL_BUSY_SESSION);
  if (busy) {
    const perSession = db.prepare(
      "select * from events where session_id = ? and seq > ? order by seq limit 1000",
    );
    const label = `events after seq for session ${busy.session_id}`;
    timings.push(timeQuery(label, () => perSession.all(busy.session_id, 0)));
  }
}
if (hasTable("items")) {
  const thread = one(SQL_BUSY_THREAD);
  if (thread) {
    const page = db.prepare(
      "select * from items where session_id = ? and thread_id = ? and position > ? order by position limit 100",
    );
    const label = `items page for thread ${thread.thread_id}`;
    timings.push(timeQuery(label, () => page.all(thread.session_id, thread.thread_id, -1)));
  }
}
if (hasTable("item_search")) {
  timings.push(timeQuery("search-index count", () => one("select count(*) as n from item_search")));
}
db.close();

const report = {
  file,
  fileBytes,
  pageSize,
  pageCount,
  freelistCount,
  journalMode,
  dbstatNote,
  objects,
  objectTotals,
  eventTypes,
  oversized,
  oversizedTotal,
  duplicates,
  sampleSize: sample,
  timings,
};

const fmtBytes = (n) => {
  if (n === null || n === undefined) return "?";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
};

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const table = (headers, rows) => {
    const cells = [headers, ...rows].map((row) => row.map(String));
    const widths = headers.map((_, i) => Math.max(...cells.map((row) => row[i].length)));
    for (const row of cells) {
      const text = row.map((cell, i) => cell.padEnd(widths[i])).join("  ");
      console.log(text.trimEnd());
    }
  };
  console.log(`file            ${file} (${fileBytes} bytes, ${fmtBytes(fileBytes)})`);
  console.log(`page_size       ${pageSize}`);
  console.log(`page_count      ${pageCount}`);
  console.log(`freelist_count  ${freelistCount} (${fmtBytes(freelistCount * pageSize)})`);
  console.log(`journal_mode    ${journalMode}`);

  if (dbstatNote) {
    console.log(`\nObjects: ${dbstatNote}`);
    table(
      ["rows", "name"],
      objects.map((o) => [o.rows ?? "?", o.name]),
    );
  } else {
    console.log(`\nObjects by storage (dbstat, top ${objects.length} by bytes)`);
    table(
      ["bytes", "pages", "type", "name"],
      objects.map((o) => [fmtBytes(o.bytes), o.pages, o.type, o.name]),
    );
    console.log("\nTotals per type");
    table(
      ["bytes", "pages", "type"],
      objectTotals.map((t) => [fmtBytes(t.bytes), t.pages, t.type]),
    );
  }

  if (!hasEvents) {
    console.log("\nEvents: table 'events' not found; skipping event sections.");
  } else {
    console.log("\nEvents by type (top 30 by payload bytes)");
    table(
      ["rows", "payload", "max", "avg", "share", "type"],
      eventTypes.map((t) => [
        t.rows,
        fmtBytes(t.payloadBytes),
        fmtBytes(t.maxPayloadBytes),
        fmtBytes(t.avgPayloadBytes),
        `${(t.share * 100).toFixed(1)}%`,
        t.type,
      ]),
    );
    const overLine = `${oversizedTotal.rows} rows, ${fmtBytes(oversizedTotal.bytes)}`;
    console.log(`\nOversized events (payload > 32768 bytes): ${overLine}`);
    table(
      ["rows", "bytes", "type"],
      oversized.map((o) => [o.rows, fmtBytes(o.bytes), o.type]),
    );
    console.log(`\nDuplicate payloads (up to ${sample} rows per type, sha256)`);
    table(
      ["sampled", "distinct", "dupe share", "type"],
      duplicates.map((d) => [
        d.sampled,
        d.distinct,
        `${(d.duplicateShare * 100).toFixed(1)}%`,
        d.type,
      ]),
    );
  }

  console.log("\nQuery timings (median of 5 runs)");
  if (timings.length === 0) console.log("  (nothing to time)");
  for (const t of timings) {
    const ms = t.ms === null ? "n/a" : `${t.ms.toFixed(2)} ms`;
    console.log(`  ${ms.padStart(10)}  ${t.name}${t.note ? ` (${t.note})` : ""}`);
  }
}
