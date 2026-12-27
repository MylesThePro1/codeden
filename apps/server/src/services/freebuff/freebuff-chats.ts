import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface FreebuffMessage {
  [key: string]: unknown;
}

export interface FreebuffChat {
  title: string | null;
  project: string | null;
  lastActivity: string | null;
  messages: FreebuffMessage[];
  rawThread?: Record<string, unknown>;
  error?: string;
}

export interface FreebuffProjectChats {
  name: string;
  path: string;
  chats: FreebuffChat[];
  error?: string;
}

export interface FreebuffChatsResult {
  root: string;
  projects: FreebuffProjectChats[];
  refreshedAt: string;
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: FreebuffChatsResult }>();

function pickFirst(row: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v);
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

function readOneDb(dbPath: string): { chats: FreebuffChat[]; error?: string } {
  const dir = join(
    tmpdir(),
    `codeden-freebuff-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(dir, { recursive: true });
  let db: DatabaseSync | null = null;
  try {
    const copy = copyDb(dbPath, dir);
    db = new DatabaseSync(copy, { openAsReadOnly: true } as any);
    // Ensure tables exist
    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
      ).map((r) => r.name),
    );
    if (!tables.has("threads")) {
      return { chats: [], error: "threads table missing" };
    }
    if (!tables.has("messages")) {
      return { chats: [], error: "messages table missing" };
    }
    const threads = db.prepare("SELECT * FROM threads").all() as Record<string, unknown>[];
    const messages = db.prepare("SELECT * FROM messages").all() as Record<string, unknown>[];
    const chats: FreebuffChat[] = threads.map((t) => {
      const threadId = pickFirst(t, ["id", "thread_id", "uuid"]);
      const threadMessages = messages.filter((m) => {
        const mid = pickFirst(m, ["thread_id", "threadId", "conversation_id"]);
        return threadId !== null && mid === threadId;
      });
      return {
        title: pickFirst(t, ["title", "name", "subject"]),
        project: pickFirst(t, ["project", "project_name", "projectName", "project_id"]),
        lastActivity: pickFirst(t, [
          "updated_at",
          "updatedAt",
          "last_activity",
          "lastActivity",
          "modified_at",
          "created_at",
        ]),
        messages: threadMessages,
        rawThread: t,
      };
    });
    return { chats };
  } catch (err) {
    return { chats: [], error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      if (db && db.isOpen) db.close();
    } catch {
      // ignore
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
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
      const { chats, error } = readOneDb(dbPath);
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
