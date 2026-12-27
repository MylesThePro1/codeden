import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface FreebuffMessage {
  role: string | null;
  text: string;
  createdAt: string | null;
}

export interface FreebuffChatSummary {
  id: string;
  title: string | null;
  project: string | null;
  lastActivity: string | null;
  messageCount: number;
}

export interface FreebuffChatDetail {
  id: string;
  title: string | null;
  project: string | null;
  lastActivity: string | null;
  messages: FreebuffMessage[];
}

export interface FreebuffProjectChats {
  name: string;
  path: string;
  chats: FreebuffChatSummary[];
  error?: string;
}

export interface FreebuffChatsResult {
  root: string;
  projects: FreebuffProjectChats[];
  refreshedAt: string;
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: FreebuffChatsResult }>();

interface ThreadRow {
  id: string;
  title: string;
  project_path: string;
  updated_at: number;
}

interface MessageRow {
  role: string;
  parts_json: string;
  ts: number;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The readable text of a message: what was said, and one line for each step the agent took. */
function messageText(partsJson: string): string {
  let parts: unknown;
  try {
    parts = JSON.parse(partsJson);
  } catch {
    return "";
  }
  if (!Array.isArray(parts)) return "";
  const lines: string[] = [];
  for (const part of parts as { kind?: string; text?: unknown; toolName?: unknown }[]) {
    if (part?.kind === "text" && typeof part.text === "string") lines.push(part.text);
    else if (part?.kind === "tool" && typeof part.toolName === "string")
      lines.push(`[${part.toolName}]`);
  }
  return lines.join("\n").trim();
}

/** Freebuff keeps its own layout: say so when an update changed it, instead of showing nothing. */
function missingColumns(db: DatabaseSync): string | null {
  const needed = {
    threads: ["id", "title", "project_path", "updated_at"],
    messages: ["seq", "thread_id", "role", "parts_json", "ts"],
  };
  for (const [table, columns] of Object.entries(needed)) {
    const have = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((r) => r.name),
    );
    if (have.size === 0) return `${table} table missing`;
    const missing = columns.filter((c) => !have.has(c));
    if (missing.length > 0) return `${table}.${missing.join(", ")} missing`;
  }
  return null;
}

function copyDb(srcDb: string, destDir: string): string {
  const destDb = join(destDir, "desktop-v2.db");
  copyFileSync(srcDb, destDb);
  for (const suffix of ["-wal", "-shm"]) {
    const src = srcDb + suffix;
    if (existsSync(src)) copyFileSync(src, destDb + suffix);
  }
  return destDb;
}

interface OpenedDb {
  db: DatabaseSync;
  cleanup: () => void;
}

function openCopy(dbPath: string): OpenedDb {
  const dir = join(
    tmpdir(),
    `codeden-freebuff-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(dir, { recursive: true });
  const copy = copyDb(dbPath, dir);
  const db = new DatabaseSync(copy, { readOnly: true });
  return {
    db,
    cleanup: () => {
      try {
        if (db.isOpen) db.close();
      } catch {
        // ignore
      }
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

function readProjectSummary(dbPath: string): { chats: FreebuffChatSummary[]; error?: string } {
  let opened: OpenedDb | undefined;
  try {
    opened = openCopy(dbPath);
    const error = missingColumns(opened.db);
    if (error) return { chats: [], error };
    const rows = opened.db
      .prepare(
        `SELECT t.id, t.title, t.project_path, t.updated_at, COUNT(m.seq) AS count
         FROM threads t LEFT JOIN messages m ON m.thread_id = t.id
         GROUP BY t.id ORDER BY t.updated_at DESC`,
      )
      .all() as unknown as (ThreadRow & { count: number })[];
    return {
      chats: rows.map((t) => ({
        id: t.id,
        title: t.title,
        project: t.project_path,
        lastActivity: iso(t.updated_at),
        messageCount: t.count,
      })),
    };
  } catch (err) {
    return { chats: [], error: err instanceof Error ? err.message : String(err) };
  } finally {
    opened?.cleanup();
  }
}

export function readFreebuffChat(
  root: string | undefined,
  projectName: string,
  threadId: string,
): FreebuffChatDetail | { error: string } {
  // The name comes from the address: only a folder directly under Freebuff's projects.
  if (basename(projectName) !== projectName || projectName === "." || projectName === "..")
    return { error: "database not found" };
  const base = root || defaultFreebuffRoot();
  const dbPath = join(base, "projects", projectName, "desktop-v2.db");
  if (!existsSync(dbPath)) return { error: "database not found" };
  let opened: OpenedDb | undefined;
  try {
    opened = openCopy(dbPath);
    const error = missingColumns(opened.db);
    if (error) return { error };
    const thread = opened.db
      .prepare("SELECT id, title, project_path, updated_at FROM threads WHERE id = ?")
      .get(threadId) as unknown as ThreadRow | undefined;
    if (!thread) return { error: "chat not found" };
    const rows = opened.db
      .prepare("SELECT role, parts_json, ts FROM messages WHERE thread_id = ? ORDER BY seq")
      .all(threadId) as unknown as MessageRow[];
    return {
      id: thread.id,
      title: thread.title,
      project: thread.project_path,
      lastActivity: iso(thread.updated_at),
      messages: rows
        .map((m) => ({ role: m.role, text: messageText(m.parts_json), createdAt: iso(m.ts) }))
        .filter((m) => m.text !== ""),
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    opened?.cleanup();
  }
}

export function defaultFreebuffRoot(): string {
  return join(homedir(), ".config", "freebuff-desktop");
}

export function readFreebuffChats(root?: string, force = false): FreebuffChatsResult {
  const base = root || defaultFreebuffRoot();
  const now = Date.now();
  const cached = cache.get(base);
  if (!force && cached && now - cached.at < CACHE_TTL_MS) return cached.value;

  const projectsDir = join(base, "projects");
  const projects: FreebuffProjectChats[] = [];
  if (existsSync(projectsDir)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(projectsDir);
    } catch {
      entries = [];
    }
    for (const name of entries) {
      const dbPath = join(projectsDir, name, "desktop-v2.db");
      if (!existsSync(dbPath)) continue;
      const stat = statSync(dbPath);
      if (!stat.isFile()) continue;
      const { chats, error } = readProjectSummary(dbPath);
      projects.push({ name, path: dbPath, chats, error });
    }
  }
  const result: FreebuffChatsResult = {
    root: base,
    projects,
    refreshedAt: new Date().toISOString(),
  };
  cache.set(base, { at: now, value: result });
  return result;
}
