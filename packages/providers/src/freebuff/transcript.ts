import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Item, Usage } from "@codeden/contracts";
import { type ToolState, toolCallItem } from "../opencode/items";

export interface FreebuffStep {
  /** The same for a step while it runs and when it ends. */
  key: string;
  done: boolean;
  item: Item;
}

/** The chat CodeDen's message was sent in, and what happened there since. */
export interface FreebuffLook {
  chat: string;
  /** The folder that chat works in. */
  folder: string;
  steps: FreebuffStep[];
  /** Set once Freebuff's turn is over: how it says it ended. */
  ended: string | null;
  usage: Usage | null;
}

interface Part {
  kind?: string;
  id?: string;
  text?: unknown;
  toolName?: unknown;
  input?: Record<string, unknown>;
  output?: unknown;
  status?: string;
  exitCode?: unknown;
}

/** Freebuff's tool names, as the ones CodeDen already knows how to show. */
const TOOLS: Readonly<Record<string, string>> = {
  run_terminal_command: "shell",
  read_files: "read",
  read_file: "read",
  write_file: "write",
  str_replace: "edit",
  code_search: "grep",
  glob: "glob",
  web_search: "websearch",
  read_url: "webfetch",
};

const count = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;

function usageOf(metrics: string[]): Usage | null {
  const sum = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 };
  let found = false;
  for (const raw of metrics) {
    const usage = (JSON.parse(raw) as { usage?: Record<string, unknown> }).usage;
    if (!usage) continue;
    found = true;
    sum.inputTokens += count(usage.inputTokens) ?? 0;
    sum.outputTokens += count(usage.outputTokens) ?? 0;
    sum.cachedInputTokens += count(usage.cachedInputTokens) ?? 0;
    sum.reasoningTokens += count(usage.reasoningOutputTokens) ?? 0;
  }
  if (!found) return null;
  // Freebuff counts cached tokens inside the input; CodeDen counts them apart.
  return { ...sum, inputTokens: Math.max(0, sum.inputTokens - sum.cachedInputTokens) };
}

/**
 * Finds the message a person sent in Freebuff by the task number in it, and reads what the agent
 * did after it. Freebuff keeps each project's chats in its own SQLite file. Only copies are
 * opened, and only when a file changed: nothing here writes to Freebuff or controls it.
 */
export class FreebuffTranscript {
  private file: string | undefined;
  private readonly stamps = new Map<string, string>();
  private readonly seen = new Map<string, string>();

  constructor(
    private readonly root: string,
    private readonly task: string,
    private readonly cwd: string,
    private readonly since: number,
  ) {}

  /** What is new since the last look; undefined when nothing changed or nobody sent it yet. */
  look(): FreebuffLook | undefined {
    for (const file of this.file ? [this.file] : this.databases()) {
      const stamp = stampOf(file);
      if (stamp === null || this.stamps.get(file) === stamp) continue;
      const found = this.readCopy(file);
      this.stamps.set(file, stamp);
      if (!found) continue;
      this.file = file;
      return found;
    }
    return undefined;
  }

  private databases(): string[] {
    const projects = join(this.root, "projects");
    if (!existsSync(projects)) return [];
    return readdirSync(projects)
      .map((name) => join(projects, name, "desktop-v2.db"))
      .filter((file) => existsSync(file) && changedAt(file) >= this.since);
  }

  /** Throws when the copy was taken in the middle of a write; the next look tries again. */
  private readCopy(file: string): FreebuffLook | undefined {
    const dir = mkdtempSync(join(tmpdir(), "codeden-freebuff-"));
    let db: DatabaseSync | undefined;
    try {
      const copy = join(dir, "chats.db");
      copyFileSync(file, copy);
      if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`);
      db = new DatabaseSync(copy);
      return this.read(db);
    } finally {
      db?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private read(db: DatabaseSync): FreebuffLook | undefined {
    const sent = db
      .prepare(
        `select seq, thread_id from messages
         where role = 'user' and ts >= ? and instr(parts_json, ?) > 0 order by seq desc limit 1`,
      )
      .get(this.since, this.task) as { seq: number; thread_id: string } | undefined;
    if (!sent) return undefined;
    const thread = db
      .prepare(
        `select project_path, turn_state, last_turn_outcome, last_turn_finished_at, last_prompt_at
         from threads where id = ?`,
      )
      .get(sent.thread_id) as
      | {
          project_path: string;
          turn_state: string;
          last_turn_outcome: string | null;
          last_turn_finished_at: number | null;
          last_prompt_at: number | null;
        }
      | undefined;
    if (!thread) return undefined;
    const rows = db
      .prepare(
        `select seq, parts_json, metrics_json from messages
         where thread_id = ? and seq > ? and role = 'assistant' order by seq`,
      )
      .all(sent.thread_id, sent.seq) as { seq: number; parts_json: string; metrics_json: string }[];
    const over =
      thread.turn_state === "idle" &&
      thread.last_turn_finished_at !== null &&
      thread.last_turn_finished_at >= Math.max(this.since, thread.last_prompt_at ?? 0);
    const steps: FreebuffStep[] = [];
    for (const [r, row] of rows.entries()) {
      const parts = JSON.parse(row.parts_json) as Part[];
      for (const [i, part] of parts.entries()) {
        const last = r === rows.length - 1 && i === parts.length - 1;
        const step = this.step(`${row.seq}:${part.id ?? i}`, part, over || !last, over);
        if (!step) continue;
        const state = step.done ? "done" : "running";
        if (this.seen.get(step.key) === state) continue;
        this.seen.set(step.key, state);
        steps.push(step);
      }
    }
    return {
      chat: sent.thread_id,
      folder: thread.project_path,
      steps,
      ended: over ? (thread.last_turn_outcome ?? "completed") : null,
      usage: over ? usageOf(rows.map((row) => row.metrics_json)) : null,
    };
  }

  /** `written`: the agent moved on from this part. `over`: its whole turn ended. */
  private step(key: string, part: Part, written: boolean, over: boolean): FreebuffStep | undefined {
    if (part.kind === "text" || part.kind === "reasoning") {
      const text = typeof part.text === "string" ? part.text.trim() : "";
      if (!text || !written) return undefined;
      const kind = part.kind === "text" ? "assistant_message" : "reasoning";
      return { key, done: true, item: { id: key, kind, status: "completed", text } };
    }
    if (part.kind !== "tool" || typeof part.toolName !== "string") return undefined;
    const input = part.input ?? {};
    const failed = part.status === "failure" || part.status === "error";
    const done = part.status !== undefined || over;
    const output = typeof part.output === "string" ? part.output : undefined;
    const exit = count(part.exitCode);
    const paths = Array.isArray(input.paths) ? input.paths : [];
    const path = input.path ?? paths[0];
    const state: ToolState = {
      id: key,
      name: TOOLS[part.toolName] ?? part.toolName,
      input: { ...input, ...(typeof path === "string" ? { path } : {}) },
      status: failed ? "failed" : done ? "completed" : "in_progress",
      ...(output ? { output } : {}),
      ...(exit !== undefined ? { metadata: { exit } } : {}),
    };
    const item = toolCallItem(state, { cwd: this.cwd, mcpServers: [] });
    return item ? { key, done, item } : undefined;
  }
}

/** When Freebuff last wrote to a chat file, or 0 when it is gone. */
function changedAt(file: string): number {
  return Math.max(
    0,
    ...[file, `${file}-wal`].map((f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0),
  );
}

function stampOf(file: string): string | null {
  if (!existsSync(file)) return null;
  return [file, `${file}-wal`]
    .map((f) => {
      const stat = statSync(f, { throwIfNoEntry: false });
      return stat ? `${stat.mtimeMs}:${stat.size}` : "-";
    })
    .join("|");
}
