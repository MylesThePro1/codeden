import { DatabaseSync } from "node:sqlite";
import type { Item } from "@codeden/contracts";
import { contentText, diffsOf, type ToolState, toolCallItem } from "../opencode/items";
import type { OcToolContent } from "../opencode/protocol";

/** One step of the agent in the app: what it wrote, or a tool it ran. */
export interface FreecodeStep {
  /** The same for a step while it runs and when it ends. */
  key: string;
  done: boolean;
  item: Item;
}

interface Row {
  message_id: string;
  ordinal: number;
  time_updated: number;
  data: string;
  /** Set once the model finished writing this message. */
  written: number | null;
}

interface ToolPart {
  type: "tool";
  name: string;
  state: {
    status: string;
    input?: Record<string, unknown>;
    content?: OcToolContent[];
    error?: { message?: string };
    metadata?: Record<string, unknown>;
  };
  time?: { ran?: number; completed?: number };
}
type Part = ToolPart | { type: "text" | "reasoning"; text?: string } | { type: "other" };

/** A message is picked up by a `wait` that started up to 90 s before it was sent. */
const WAIT_MS = 120_000;
const LIMIT_STATUS = new Set([402, 429]);
/** Too many chats at once is also a 429, but it passes when one of them ends. */
const BUSY = /runs are busy/i;
/** The helper's own calls: CodeDen shows what they send, not that they ran. */
const HELPER = /codeden\.mjs["']?\s+(wait|say|done|failed)\b/;

/**
 * What the agent in the freecode app does for one message, step by step. The app's engine is
 * OpenCode and keeps each chat in its own SQLite file; this only ever reads it. Without the
 * file, or with a layout it doesn't know, there are no steps and the chat still gets the
 * replies the agent sends.
 */
export class FreecodeTranscript {
  private db: DatabaseSync | undefined;
  private at: { session: string; message: string; ordinal: number } | undefined;
  private readonly seen = new Map<string, number>();
  private broken = false;

  constructor(
    private readonly path: string,
    private readonly job: string,
    private readonly cwd: string,
    private readonly sentAt = Date.now(),
  ) {}

  /** Steps that are new or ended since the last call, in order. */
  steps(): FreecodeStep[] {
    if (this.broken) return [];
    try {
      this.db ??= new DatabaseSync(this.path, { readOnly: true, timeout: 200 });
      this.at ??= this.find(this.db);
      return this.at ? this.read(this.db, this.at) : [];
    } catch (error) {
      // The app is writing: look again next time.
      if (!/busy|locked/i.test(String(error))) {
        this.broken = true;
        this.close();
      }
      return [];
    }
  }

  /** What freecode said when it last refused the chat because its allowance is used up. */
  limitReached(): string | undefined {
    if (this.broken || !this.db || !this.at) return undefined;
    try {
      const row = this.db
        .prepare(
          `select data ->> '$.error.message' as message, data ->> '$.error.status' as status
           from session_message where session_id = ? and id > ? and type = 'assistant'
           order by id desc limit 1`,
        )
        .get(this.at.session, this.at.message);
      const message = String(row?.message ?? "");
      if (!message || !LIMIT_STATUS.has(Number(row?.status)) || BUSY.test(message))
        return undefined;
      return message;
    } catch {
      return undefined;
    }
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  /** The step in which the agent was given the message; everything after it is work on it. */
  private find(db: DatabaseSync): typeof this.at {
    const row = db
      .prepare(
        `select session_id, message_id, ordinal from session_part
         where type = 'tool' and time_created >= ? and instr(data, ?) > 0
         order by time_created limit 1`,
      )
      .get(this.sentAt - WAIT_MS, `MESSAGE ${this.job}`);
    if (!row) return undefined;
    return {
      session: String(row.session_id),
      message: String(row.message_id),
      ordinal: Number(row.ordinal),
    };
  }

  private read(db: DatabaseSync, at: NonNullable<typeof this.at>): FreecodeStep[] {
    const rows = db
      .prepare(
        `select p.message_id, p.ordinal, p.time_updated, p.data,
                coalesce(m.data ->> '$.time.streamed', m.data ->> '$.time.completed') as written
         from session_part p join session_message m on m.id = p.message_id
         where p.session_id = ? and p.message_id >= ?
         order by p.message_id, p.ordinal`,
      )
      .all(at.session, at.message) as unknown as Row[];
    const steps: FreecodeStep[] = [];
    for (const row of rows) {
      if (row.message_id === at.message && row.ordinal <= at.ordinal) continue;
      const key = `${row.message_id}:${row.ordinal}`;
      if (this.seen.get(key) === Number.POSITIVE_INFINITY) continue;
      if (this.seen.get(key) === row.time_updated && row.written === null) continue;
      const step = this.step(key, JSON.parse(row.data) as Part, row.written !== null);
      const known = this.seen.has(key);
      this.seen.set(key, step?.done === false ? row.time_updated : Number.POSITIVE_INFINITY);
      if (!step) {
        // Text still being written: look at it again.
        if (row.written === null) this.seen.delete(key);
        continue;
      }
      if (step.done || !known) steps.push(step);
    }
    return steps;
  }

  private step(key: string, part: Part, written: boolean): FreecodeStep | undefined {
    if (part.type === "text" || part.type === "reasoning") {
      const text = part.text?.trim();
      if (!text || !written) return undefined;
      const kind = part.type === "text" ? "assistant_message" : "reasoning";
      return { key, done: true, item: { id: key, kind, status: "completed", text } };
    }
    if (part.type !== "tool") return undefined;
    const { status, input = {}, content, error, metadata } = part.state;
    if (HELPER.test(String(input.command ?? ""))) return undefined;
    const ended = status === "completed" || status === "error";
    const output = contentText(content);
    const diffs = diffsOf(metadata);
    const state: ToolState = {
      id: key,
      name: part.name,
      input,
      status: status === "completed" ? "completed" : ended ? "failed" : "in_progress",
      ...(output ? { output } : {}),
      ...(error?.message ? { error: error.message } : {}),
      ...(metadata ? { metadata } : {}),
      ...(diffs ? { diffs } : {}),
      ...(part.time?.ran ? { startedAt: part.time.ran } : {}),
      ...(part.time?.completed ? { endedAt: part.time.completed } : {}),
    };
    const item = toolCallItem(state, { cwd: this.cwd, mcpServers: [] });
    return item ? { key, done: ended, item } : undefined;
  }
}
