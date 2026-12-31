import { DatabaseSync } from "node:sqlite";
import type { Item, Usage } from "@codeden/contracts";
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

/** A message is picked up by a `wait` that may have started long before it was sent. */
const MARKER_WINDOW = 7 * 86_400_000;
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

  /**
   * The turn's tokens from the app's assistant messages in this chat: the same per-call counts
   * OpenCode reports, summed across the turn. Null when none of them carries token counts.
   */
  usage(): Usage | null {
    if (this.broken) return null;
    try {
      this.db ??= new DatabaseSync(this.path, { readOnly: true, timeout: 200 });
      this.at ??= this.find(this.db);
      if (!this.at) return null;
      const rows = this.db
        .prepare(
          `select data from session_message
           where session_id = ? and type = 'assistant' and id >= ? order by id`,
        )
        .all(this.at.session, this.at.message) as { data: string }[];
      let input = 0;
      let output = 0;
      let reasoning = 0;
      let cacheRead = 0;
      let cacheWrite = 0;
      let cost = 0;
      let found = false;
      for (const row of rows) {
        const data = JSON.parse(row.data) as {
          tokens?: {
            input?: unknown;
            output?: unknown;
            reasoning?: unknown;
            cache?: { read?: unknown; write?: unknown };
          };
          cost?: unknown;
        };
        const tokens = data.tokens;
        if (!tokens) continue;
        found = true;
        input += count(tokens.input);
        output += count(tokens.output);
        reasoning += count(tokens.reasoning);
        cacheRead += count(tokens.cache?.read);
        cacheWrite += count(tokens.cache?.write);
        if (typeof data.cost === "number" && Number.isFinite(data.cost))
          cost += Math.max(0, data.cost);
      }
      if (!found) return null;
      return {
        inputTokens: input,
        outputTokens: output + reasoning,
        cachedInputTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        reasoningTokens: reasoning,
        ...(cost > 0 ? { costUsd: Math.round(cost * 1e8) / 1e8 } : {}),
      };
    } catch {
      return null;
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
    // The helper's `wait` prints `MESSAGE <job id>` when it takes the message. Older flows put
    // that in the wait's tool part; the app now wakes the chat with a message of its own that
    // carries it. Either way the job id names exactly one record, so a wide window is safe.
    const row = db
      .prepare(
        `select session_id, message_id, ordinal from session_part
         where type = 'tool' and time_created >= ? and instr(data, ?) > 0
         order by time_created desc limit 1`,
      )
      .get(this.sentAt - MARKER_WINDOW, `MESSAGE ${this.job}`);
    if (row) {
      return {
        session: String(row.session_id),
        message: String(row.message_id),
        ordinal: Number(row.ordinal),
      };
    }
    const woken = db
      .prepare(
        `select session_id, id as message_id from session_message
         where time_created >= ? and data like '%' || ? || '%'
         order by time_created desc limit 1`,
      )
      .get(this.sentAt - MARKER_WINDOW, `MESSAGE ${this.job}`);
    if (!woken) return undefined;
    return { session: String(woken.session_id), message: String(woken.message_id), ordinal: 0 };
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

/** A token count from the app's JSON, or zero when absent or not a number. */
function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}
