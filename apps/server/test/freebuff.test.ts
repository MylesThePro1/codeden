import { DatabaseSync } from "node:sqlite";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFreebuffChats, readFreebuffChat } from "../src/services/freebuff/freebuff-chats";
import { listFreebuffTasks, writeFreebuffTask } from "../src/services/freebuff/freebuff-tasks";

describe("freebuff chats", () => {
  const root = join(tmpdir(), `fb-${Math.random().toString(36).slice(2)}`);
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("reads a small sqlite database", () => {
    const proj = join(root, "projects", "demo");
    mkdirSync(proj, { recursive: true });
    const db = new DatabaseSync(join(proj, "desktop-v2.db"));
    db.exec("CREATE TABLE threads (id TEXT, title TEXT, project TEXT, updated_at TEXT)");
    db.exec("CREATE TABLE messages (thread_id TEXT, role TEXT, text TEXT, created_at TEXT)");
    db.prepare("INSERT INTO threads VALUES (?,?,?,?)").run("t1", "Chat", "demo", "2025-01-01");
    db.prepare("INSERT INTO messages VALUES (?,?,?,?)").run("t1", "user", "hello", "2025-01-01");
    db.prepare("INSERT INTO messages VALUES (?,?,?,?)").run("t1", "assistant", "", "2025-01-01");
    db.close();

    const result = readFreebuffChats(root, true);
    const demo = result.projects.find((p) => p.name === "demo");
    expect(demo).toBeDefined();
    expect(demo!.chats[0]!.messageCount).toBe(2);
    const detail = readFreebuffChat(root, "demo", "t1");
    if (!("messages" in detail)) throw new Error("no detail");
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0]).toEqual({ role: "user", text: "hello", createdAt: "2025-01-01" });
  });

  it("handles a missing table", () => {
    const proj = join(root, "projects", "demo2");
    mkdirSync(proj, { recursive: true });
    const db = new DatabaseSync(join(proj, "desktop-v2.db"));
    db.exec("CREATE TABLE threads (id TEXT)");
    db.close();
    const result = readFreebuffChats(root, true);
    expect(result.projects.find((p) => p.name === "demo2")!.error).toContain("messages table missing");
  });
});

describe("freebuff task files", () => {
  const proj = join(tmpdir(), `proj-${Math.random().toString(36).slice(2)}`);
  afterEach(() => rmSync(proj, { recursive: true, force: true }));

  it("does not overwrite and lists open and done", async () => {
    const a = writeFreebuffTask(proj, { title: "Task", goal: "g" });
    const b = writeFreebuffTask(proj, { title: "Task", goal: "g2" });
    expect(a.name).not.toBe(b.name);
    expect(b.name).toBe("task-2.md");
    // mark first as done by moving file
    const { renameSync } = await import("node:fs");
    mkdirSync(join(proj, "freebuff-tasks", "done"), { recursive: true });
    renameSync(a.path, join(proj, "freebuff-tasks", "done", a.name));
    const tasks = listFreebuffTasks(proj);
    expect(tasks.filter((t) => t.status === "open")).toHaveLength(1);
    expect(tasks.filter((t) => t.status === "done")).toHaveLength(1);
  });
});
