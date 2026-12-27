import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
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

const ID_KEYS = ["id", "thread_id", "threadId", "uuid"];
const TITLE_KEYS = ["title", "name", "subject"];
const PROJECT_KEYS = ["project", "project_name", "projectName", "project_id"];
const ACTIVITY_KEYS = [
  "updated_at",
  "updatedAt",
  "last_activity",
  "lastActivity",
  "modified_at",
  "created_at",
];
const TEXT_KEYS = ["text", "content", "body", "message"];
const ROLE_KEYS = ["role", "sender", "speaker", "author", "from"];
const CREATED_KEYS = ["created_at", "createdAt", "timestamp", "time", "date"];
const THREAD_REF_KEYS = ["thread_id", "threadId", "conversation_id", "chat_id"];

function pickFirst(row: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v);
  }
  return null;
}

function columnNames(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.map((r) => r.name);
}

function findColumn(columns: string[], keys: string[]): string | null {
  const lower = columns.map((c) => c.toLowerCase());
  for (const k of keys) {
    const idx = lower.indexOf(k.toLowerCase());
    if (idx >= 0) return columns[idx] as string;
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
  const { db, cleanup } = openCopy(dbPath);
  try {
    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
      ).map((r) => r.name),
    );
    if (!tables.has("threads")) return { chats: [], error: "threads table missing" };
    if (!tables.has("messages")) return { chats: [], error: "messages table missing" };

    const threadCols = columnNames(db, "threads");
    const messageCols = columnNames(db, "messages");
    const idCol = findColumn(threadCols, ID_KEYS);
    if (!idCol) return { chats: [], error: "threads id column missing" };
    const titleCol = findColumn(threadCols, TITLE_KEYS);
    const projectCol = findColumn(threadCols, PROJECT_KEYS);
    const activityCol = findColumn(threadCols, ACTIVITY_KEYS);
    const threadRefCol = findColumn(messageCols, THREAD_REF_KEYS);

    const threads = db.prepare(`SELECT * FROM threads`).all() as Record<string, unknown>[];
    const counts = new Map<string, number>();
    if (threadRefCol) {
      const rows = db
        .prepare(
          `SELECT ${threadRefCol} AS tid, COUNT(*) AS c FROM messages GROUP BY ${threadRefCol}`,
        )
        .all() as { tid: unknown; c: number }[];
      for (const r of rows) counts.set(String(r.tid), r.c);
    }

    const chats: FreebuffChatSummary[] = threads.map((t) => {
      const id = String(t[idCol]);
      return {
        id,
        title: titleCol ? pickFirst(t, [titleCol]) : null,
        project: projectCol ? pickFirst(t, [projectCol]) : null,
        lastActivity: activityCol ? pickFirst(t, [activityCol]) : null,
        messageCount: counts.get(id) ?? 0,
      };
    });
    return { chats };
  } catch (err) {
    return { chats: [], error: err instanceof Error ? err.message : String(err) };
  } finally {
    cleanup();
  }
}

export function readFreebuffChat(
  root: string | undefined,
  projectName: string,
  threadId: string,
): FreebuffChatDetail | { error: string } {
  const base = root || defaultFreebuffRoot();
  const dbPath = join(base, "projects", projectName, "desktop-v2.db");
  if (!existsSync(dbPath)) return { error: "database not found" };
  const { db, cleanup } = openCopy(dbPath);
  try {
    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
      ).map((r) => r.name),
    );
    if (!tables.has("threads") || !tables.has("messages"))
      return { error: "required table missing" };

    const threadCols = columnNames(db, "threads");
    const messageCols = columnNames(db, "messages");
    const idCol = findColumn(threadCols, ID_KEYS);
    const threadRefCol = findColumn(messageCols, THREAD_REF_KEYS);
    if (!idCol || !threadRefCol) return { error: "required column missing" };

    const thread = db.prepare(`SELECT * FROM threads WHERE ${idCol} = ?`).get(threadId) as
      | Record<string, unknown>
      | undefined;
    if (!thread) return { error: "thread not found" };

    const titleCol = findColumn(threadCols, TITLE_KEYS);
    const projectCol = findColumn(threadCols, PROJECT_KEYS);
    const activityCol = findColumn(threadCols, ACTIVITY_KEYS);
    const textCol = findColumn(messageCols, TEXT_KEYS);
    const roleCol = findColumn(messageCols, ROLE_KEYS);
    const createdCol = findColumn(messageCols, CREATED_KEYS);

    const rows = db
      .prepare(`SELECT * FROM messages WHERE ${threadRefCol} = ?`)
      .all(threadId) as Record<string, unknown>[];

    const messages: FreebuffMessage[] = [];
    for (const r of rows) {
      const text = textCol ? pickFirst(r, [textCol]) : null;
      if (!text) continue;
      messages.push({
        role: roleCol ? pickFirst(r, [roleCol]) : null,
        text,
        createdAt: createdCol ? pickFirst(r, [createdCol]) : null,
      });
    }

    return {
      id: String(thread[idCol]),
      title: titleCol ? pickFirst(thread, [titleCol]) : null,
      project: projectCol ? pickFirst(thread, [projectCol]) : null,
      lastActivity: activityCol ? pickFirst(thread, [activityCol]) : null,
      messages,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    cleanup();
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
