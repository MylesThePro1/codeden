import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { freebuffCliLogUsage } from "@codeden/providers";
import type { Db } from "../../db/client";

/** Where each tool keeps its own records, read-only; tests point these at temp folders. */
export interface LocalUsageHomes {
  /** The DeepAI Code app's home (`~/.deepai-code`). */
  deepai?: string;
  /** Freebuff's CLI home (`~/.config/manicode`). */
  freebuffCli?: string;
  /** The freecode app's OpenCode database (`~/.freecode/native/data/opencode/opencode.db`). */
  freecode?: string;
}

interface Candidate {
  sessionId: string;
  turnId: string;
  cwd: string;
  startedAt: number;
  /** The next turn's start in the same session, or undefined for the last one. */
  nextStartedAt: number | undefined;
}

interface Wake {
  sessionId: string;
  at: number;
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
const money = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

interface TokenSums {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number;
}

/**
 * Fills past ledger turns that carry only estimates from the tools' own local records, which
 * hold what their result lines and transcripts never reported: DeepAI's chat files (per-call
 * usage with the cache split), Freebuff's CLI log (each call's context size) and chat
 * databases, and the freecode app's message table. Read-only everywhere: the tools' files and
 * databases are opened for reading only, and Freebuff's database is read through a copy.
 *
 * Only turns whose row is estimated or empty are rewritten, so a figure the provider reported
 * is never replaced and nothing is counted twice. Returns the number of rows filled.
 */
export function backfillLocalUsage(db: Db, homes: LocalUsageHomes = {}): number {
  // A test harness can stand in a lighter db: there is nothing to fill from then.
  if (!db.$client) return 0;
  const deepaiHome = homes.deepai ?? join(homedir(), ".deepai-code");
  const freebuffCli = homes.freebuffCli ?? join(homedir(), ".config", "manicode");
  const freecodeDb =
    homes.freecode ?? join(homedir(), ".freecode", "native", "data", "opencode", "opencode.db");
  let filled = 0;
  for (const provider of ["deepai", "freebuff", "freecode"] as const) {
    const candidates = candidatesOf(db, provider);
    if (candidates.length === 0) continue;
    if (provider === "deepai") filled += backfillDeepai(db, candidates, deepaiHome);
    if (provider === "freebuff") filled += backfillFreebuff(db, candidates, freebuffCli);
    if (provider === "freecode") filled += backfillFreecode(db, candidates, freecodeDb);
  }
  return filled;
}

/** Ledger rows that still hold only an estimate (or nothing) for turns of one provider. */
function candidatesOf(db: Db, provider: string): Candidate[] {
  const rows = db.$client
    .prepare(
      `select l.session_id sessionId, l.turn_id turnId, s.cwd cwd,
              t.started_at startedAt,
              (select min(t2.started_at) from turns t2
                 where t2.session_id = l.session_id and t2.started_at > t.started_at) nextStartedAt
         from usage_ledger l
         join sessions s on s.id = l.session_id
         join turns t on t.session_id = l.session_id and t.id = l.turn_id
        where l.provider = ?
          and (l.tokens_estimated = 1
               or (l.input_tokens + l.output_tokens + l.cache_read_tokens + l.cache_write_tokens = 0
                   and l.reported_cost_usd is null))
        order by s.id, t.started_at`,
    )
    .all(provider) as {
    sessionId: string;
    turnId: string;
    cwd: string;
    startedAt: string;
    nextStartedAt: string | null;
  }[];
  return rows.map((r) => ({
    sessionId: r.sessionId,
    turnId: r.turnId,
    cwd: r.cwd,
    startedAt: Date.parse(r.startedAt),
    nextStartedAt: r.nextStartedAt === null ? undefined : Date.parse(r.nextStartedAt),
  }));
}

/**
 * Write one row's real token counts, as the tool's own record reported them, and whether they
 * are exact per-call counts (`estimated: false`) or the tool's own context sizes
 * (`estimated: true`, which the report labels estimated). A no-op when the row already holds
 * exactly these values, so a labelled row the next start picks again is not rewritten.
 */
function fillRow(db: Db, candidate: Candidate, sums: TokenSums, estimated: boolean): boolean {
  if (sums.inputTokens + sums.outputTokens + sums.cacheReadTokens + sums.cacheWriteTokens === 0) {
    return false;
  }
  const cost = sums.costUsd > 0 ? sums.costUsd : null;
  // A labelled row the next start picks again already holds exactly these values.
  const current = db.$client
    .prepare(
      `select input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              reasoning_tokens, reported_cost_usd, tokens_estimated
         from usage_ledger where session_id = ? and turn_id = ?`,
    )
    .get(candidate.sessionId, candidate.turnId) as
    | {
        input_tokens: number;
        output_tokens: number;
        cache_read_tokens: number;
        cache_write_tokens: number;
        reasoning_tokens: number;
        reported_cost_usd: number | null;
        tokens_estimated: number;
      }
    | undefined;
  if (
    current &&
    current.input_tokens === sums.inputTokens &&
    current.output_tokens === sums.outputTokens &&
    current.cache_read_tokens === sums.cacheReadTokens &&
    current.cache_write_tokens === sums.cacheWriteTokens &&
    current.reasoning_tokens === sums.reasoningTokens &&
    current.reported_cost_usd === cost &&
    current.tokens_estimated === (estimated ? 1 : 0)
  ) {
    return false;
  }
  db.$client
    .prepare(
      `update usage_ledger
          set input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,
              reasoning_tokens = ?, reported_cost_usd = ?, tokens_estimated = ?, uncosted = null
        where session_id = ? and turn_id = ?
          and tokens_estimated = 1
              and reported_cost_usd is null`,
    )
    .run(
      sums.inputTokens,
      sums.outputTokens,
      sums.cacheReadTokens,
      sums.cacheWriteTokens,
      sums.reasoningTokens,
      cost,
      estimated ? 1 : 0,
      candidate.sessionId,
      candidate.turnId,
    );
  return true;
}

// ---------------------------------------------------------------------- deepai

/**
 * DeepAI's chat files: the session folders that name the same working folder hold every chat
 * and subagent the CLI ran there, each model call with its usage apart.
 */
function backfillDeepai(db: Db, candidates: Candidate[], home: string): number {
  const root = join(home, "userdata", "deepai", "pi", "deepai", "sessions");
  const byCwd = new Map<string, string[]>();
  for (const c of candidates) {
    const key = c.cwd.toLowerCase();
    if (byCwd.has(key)) continue;
    byCwd.set(key, deepaiFolders(root, key));
  }
  let filled = 0;
  for (const c of candidates) {
    const dirs = byCwd.get(c.cwd.toLowerCase());
    if (!dirs || dirs.length === 0) continue;
    const sums = sumsFromUsage(readDeepaiFolders(dirs, c.startedAt, c.nextStartedAt));
    // The files hold each call's usage apart: exact counts, not context sizes.
    if (fillRow(db, c, sums, false)) filled++;
  }
  return filled;
}

/** The session folders under DeepAI's sessions root whose chats name `cwd`. */
function deepaiFolders(root: string, cwd: string): string[] {
  let dirs: string[];
  try {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(root, d.name));
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const dir of dirs) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const file of files) {
      if (headCwd(join(dir, file))?.toLowerCase() !== cwd) continue;
      out.push(dir);
      break;
    }
  }
  return out;
}

interface DeepaiMessage {
  role?: unknown;
  timestamp?: unknown;
  usage?: {
    input?: unknown;
    output?: unknown;
    cacheRead?: unknown;
    cacheWrite?: unknown;
    reasoning?: unknown;
    cost?: { total?: unknown } | null;
  } | null;
}

/** The usage sums of the assistant messages the folders' chat files wrote in the range. */
function readDeepaiFolders(
  dirs: readonly string[],
  from: number,
  to: number | undefined,
): {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number;
} {
  const sums = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
  };
  let found = false;
  for (const dir of dirs) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const file of files) {
      let text: string;
      try {
        text = readFileSync(join(dir, file), "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let entry: { type?: unknown; message?: DeepaiMessage | null };
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const message = entry.message;
        const usage = message?.usage;
        if (entry.type !== "message" || message?.role !== "assistant" || !usage) continue;
        const at = message.timestamp;
        if (typeof at !== "number" || at < from) continue;
        if (to !== undefined && at >= to) continue;
        found = true;
        sums.inputTokens += count(usage.input);
        // Reasoning is billed as output; CodeDen's output tokens hold both.
        sums.outputTokens += count(usage.output) + count(usage.reasoning);
        sums.cacheReadTokens += count(usage.cacheRead);
        sums.cacheWriteTokens += count(usage.cacheWrite);
        sums.reasoningTokens += count(usage.reasoning);
        sums.costUsd += money(usage.cost?.total);
      }
    }
  }
  return found ? sums : { ...sums };
}

/** The folder a session file's opening line names, or null when it has none. */
function headCwd(file: string): string | null {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const head = Buffer.alloc(4_096);
    const read = readSync(fd, head, 0, head.length, 0);
    const text = head.subarray(0, read).toString("utf8");
    const line = text.slice(0, Math.max(0, text.indexOf("\n"))).trim();
    const entry = JSON.parse(line) as { cwd?: unknown };
    return typeof entry.cwd === "string" ? entry.cwd : null;
  } catch {
    return null;
  } finally {
    closeQuietly(fd);
  }
}

function closeQuietly(fd: number): void {
  try {
    closeSync(fd);
  } catch {
    // already closed
  }
}

// ---------------------------------------------------------------------- freebuff

/**
 * Freebuff's CLI chats: the chat whose first message names the turn's task, and the tool's own
 * log of the model calls since (each one's context size; it splits no cache). Chats of the
 * Freebuff app, which keep a metrics figure per message, are read through a copy of the
 * project's database.
 */
function backfillFreebuff(db: Db, candidates: Candidate[], cliHome: string): number {
  const root = join(cliHome, "projects");
  const markers = new Map<string, string>();
  for (const c of candidates) {
    const marker = taskMarker(db, c.sessionId, c.turnId);
    if (!marker || markers.has(marker)) continue;
    const dir = freebuffChatDir(root, marker, Math.min(...candidates.map((x) => x.startedAt)));
    if (dir) markers.set(marker, dir);
  }
  let filled = 0;
  for (const c of candidates) {
    const marker = taskMarker(db, c.sessionId, c.turnId);
    if (!marker) continue;
    const dir = markers.get(marker);
    const sums = dir
      ? sumsFromUsage(freebuffCliLogUsage(dir, c.startedAt, c.nextStartedAt) ?? {})
      : sumsFromUsage(freebuffAppUsage(root, marker, c.startedAt, c.nextStartedAt));
    // The log keeps each step's context size, never a per-call split: labelled estimated.
    if (fillRow(db, c, sums, true)) filled++;
  }
  return filled;
}

/** The turn's own task marker, from the message CodeDen sent (`[CodeDen task …]`). */
function taskMarker(db: Db, sessionId: string, turnId: string): string | null {
  const rows = db.$client
    .prepare(
      `select data from items where session_id = ? and turn_id = ? and kind = 'user_message'`,
    )
    .all(sessionId, turnId) as { data: string }[];
  for (const { data } of rows) {
    try {
      const item = JSON.parse(data) as { input?: { text?: unknown } };
      const match = /\[CodeDen task ([\w-]+)\]/.exec(String(item.input?.text ?? ""));
      if (match) return `CodeDen task ${match[1]}`;
    } catch {}
  }
  return null;
}

/** The CLI chat folder whose messages carry the marker, among chats written since. */
function freebuffChatDir(root: string, marker: string, since: number): string | undefined {
  let projects: string[];
  try {
    projects = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(root, d.name));
  } catch {
    return undefined;
  }
  for (const project of projects) {
    let chats: string[];
    try {
      chats = readdirSync(join(project, "chats")).map((c) => join(project, "chats", c));
    } catch {
      continue;
    }
    for (const chat of chats) {
      const file = join(chat, "chat-messages.json");
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat || stat.mtimeMs < since - 7 * 86_400_000) continue;
      let text: Buffer;
      try {
        text = readFileSync(file);
      } catch {
        continue;
      }
      if (text.includes(marker)) return chat;
    }
  }
  return undefined;
}

/** A chat of Freebuff's own app: its messages' metrics, read through a copy of the database. */
function freebuffAppUsage(
  root: string,
  marker: string,
  from: number,
  to: number | undefined,
): TokenSums {
  const sums = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
  };
  let projects: string[];
  try {
    projects = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(root, d.name));
  } catch {
    return sums;
  }
  for (const project of projects) {
    const file = join(project, "desktop-v2.db");
    if (!existsSync(file)) continue;
    const temp = mkdtempSync(join(tmpdir(), "codeden-freebuff-"));
    let db: DatabaseSync | undefined;
    try {
      const copy = join(temp, "chats.db");
      copyFileSync(file, copy);
      if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`);
      db = new DatabaseSync(copy);
      const rows = db
        .prepare(
          `select m.ts ts, m.metrics_json metrics from messages m
            where m.role = 'assistant' and m.ts >= ? and m.ts < ?
              and m.thread_id in (
                select thread_id from messages
                 where role = 'user' and instr(coalesce(parts_json, ''), ?) > 0)`,
        )
        .all(from, to ?? Number.MAX_SAFE_INTEGER, marker) as { ts: number; metrics: string }[];
      for (const { metrics } of rows) {
        try {
          const usage = (JSON.parse(metrics) as { usage?: Record<string, unknown> }).usage;
          if (!usage) continue;
          sums.inputTokens += count(usage.inputTokens);
          sums.outputTokens += count(usage.outputTokens);
          sums.cacheReadTokens += count(usage.cachedInputTokens);
          sums.reasoningTokens += count(usage.reasoningOutputTokens);
        } catch {}
      }
    } catch {
      // An unreadable database keeps the estimate.
    } finally {
      db?.close();
      rmSync(temp, { recursive: true, force: true });
    }
  }
  return sums;
}

// ---------------------------------------------------------------------- freecode

/**
 * The freecode app's own messages: the listener chat that took a CodeDen message is woken by a
 * message that names the job (`MESSAGE <id>\nFolder: <working folder>`), and the work's model
 * calls are the chat's assistant messages between that wake and the next one.
 */
function backfillFreecode(db: Db, candidates: Candidate[], appDb: string): number {
  let app: DatabaseSync;
  try {
    app = new DatabaseSync(appDb, { readOnly: true });
  } catch {
    return 0;
  }
  try {
    const byJob = freecodeWakes(app);
    const byFolder = new Map<string, Wake[]>();
    for (const wake of byJob.values()) {
      const list = byFolder.get(wake.folder) ?? [];
      list.push({ sessionId: wake.sessionId, at: wake.at });
      byFolder.set(wake.folder, list);
    }
    // A turn's range is from its wake to the next turn's wake, so all of a session's turns
    // are walked in order: a turn whose row was already reported consumes its wake too, and
    // only a candidate's row is rewritten.
    const perSession = new Map<string, Candidate[]>();
    for (const c of candidates) {
      const list = perSession.get(c.sessionId) ?? [];
      list.push(c);
      perSession.set(c.sessionId, list);
    }
    let filled = 0;
    for (const [sessionId, list] of perSession) {
      filled += fillFreecodeSession(db, sessionId, list, byFolder, app);
    }
    return filled;
  } finally {
    app.close();
  }
}

interface FreecodeWake {
  sessionId: string;
  at: number;
  folder: string;
}

/** The app's wake messages, as `<id> -> (chat, time, working folder)`. */
function freecodeWakes(app: DatabaseSync): Map<string, FreecodeWake> {
  const rows = app
    .prepare(
      `select id, session_id, time_created, data from session_message
        where data like '%MESSAGE %' order by time_created`,
    )
    .all() as { id: string; session_id: string; time_created: number; data: string }[];
  const out = new Map<string, FreecodeWake>();
  for (const row of rows) {
    let text = "";
    try {
      const parsed = JSON.parse(row.data) as { text?: unknown };
      text = typeof parsed.text === "string" ? parsed.text : "";
    } catch {
      continue;
    }
    const match = /MESSAGE ([\w-]+)\\nFolder: (.*?)\\n/.exec(text);
    const id = match?.[1];
    const folder = match?.[2];
    if (!id || folder === undefined) continue;
    out.set(id, {
      sessionId: row.session_id,
      at: row.time_created,
      folder: folder.replace(/\\\\/g, "\\").toLowerCase(),
    });
  }
  return out;
}

function fillFreecodeSession(
  db: Db,
  sessionId: string,
  candidates: Candidate[],
  byFolder: Map<string, Wake[]>,
  app: DatabaseSync,
): number {
  // Every turn of the session in order, with when it ended.
  const turns = db.$client
    .prepare(
      `select t.id turnId, t.started_at startedAt, t.completed_at completedAt
         from turns t where t.session_id = ? order by t.started_at`,
    )
    .all(sessionId) as { turnId: string; startedAt: string; completedAt: string | null }[];
  const wanted = new Map(candidates.map((c) => [c.turnId, c]));
  const folder = normalizeFolder(candidates[0]?.cwd ?? "");
  const wakes = (byFolder.get(folder) ?? []).slice().sort((a, b) => a.at - b.at);
  const paired: { turnId: string; wake: Wake; doneAt: number | undefined }[] = [];
  let cursor = 0;
  for (const turn of turns) {
    const startedAt = Date.parse(turn.startedAt);
    let wake: Wake | undefined;
    while (cursor < wakes.length) {
      const next: Wake | undefined = wakes[cursor];
      if (next && next.at >= startedAt - 60_000) {
        wake = next;
        cursor++;
        break;
      }
      if (next) cursor++;
      else break;
    }
    if (wake) {
      paired.push({
        turnId: turn.turnId,
        wake,
        doneAt: turn.completedAt === null ? undefined : Date.parse(turn.completedAt),
      });
    }
  }
  let filled = 0;
  for (let i = 0; i < paired.length; i++) {
    const current = paired[i];
    if (!current) continue;
    const candidate: Candidate | undefined = wanted.get(current.turnId);
    if (!candidate) continue;
    // The turn's work runs from its wake to the next turn's wake; the last one ends with the
    // turn itself (later calls belong to the listener's own keep-alive, not this message).
    const next = paired[i + 1];
    const to = next ? next.wake.at : current.doneAt;
    const sums = sumsFromUsage(freecodeChatUsage(app, current.wake.sessionId, current.wake.at, to));
    // freecode's own accounting counts the whole context resent on every step and splits into
    // no per-call figure of CodeDen's own: keep the row labelled estimated.
    if (fillRow(db, candidate, sums, true)) filled++;
  }
  return filled;
}

function normalizeFolder(cwd: string): string {
  return cwd.replace(/\\\\/g, "\\").replace(/\//g, "\\").toLowerCase();
}

/** The listener chat's assistant messages between two wakes, with their token counts. */
function freecodeChatUsage(
  app: DatabaseSync,
  chatId: string,
  from: number,
  to: number | undefined,
): TokenSums {
  const sums: TokenSums = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
  };
  try {
    const rows = app
      .prepare(
        `select data from session_message
          where session_id = ? and type = 'assistant' and time_created >= ? and time_created < ?`,
      )
      .all(chatId, from, to ?? Number.MAX_SAFE_INTEGER) as { data: string }[];
    for (const { data } of rows) {
      let message: { tokens?: Record<string, unknown>; cost?: unknown };
      try {
        message = JSON.parse(data);
      } catch {
        continue;
      }
      const tokens = message.tokens;
      if (!tokens) continue;
      const cache = (tokens.cache ?? {}) as { read?: unknown; write?: unknown };
      sums.inputTokens += count(tokens.input);
      // Reasoning is billed as output; CodeDen's output tokens hold both.
      sums.outputTokens += count(tokens.output) + count(tokens.reasoning);
      sums.cacheReadTokens += count(cache.read);
      sums.cacheWriteTokens += count(cache.write);
      sums.reasoningTokens += count(tokens.reasoning);
      sums.costUsd += money(message.cost);
    }
  } catch {
    // An unreadable database keeps the estimate.
  }
  return sums;
}

// ---------------------------------------------------------------------- shared

function sumsFromUsage(usage: {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  costUsd?: number;
}): TokenSums {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.cachedInputTokens ?? usage.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0,
    reasoningTokens: usage.reasoningTokens ?? 0,
    costUsd: usage.costUsd ?? 0,
  };
}
