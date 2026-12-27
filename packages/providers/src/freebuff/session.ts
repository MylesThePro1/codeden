import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { AgentEvent, Item, SessionOptions, UserInput } from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError } from "../adapter";
import { AsyncQueue } from "../async-queue";
import { FreebuffTranscript } from "./transcript";

export interface FreebuffTimings {
  /** How often Freebuff's chats are looked at. */
  pollMs: number;
  /** Max wait for the person to send the message in Freebuff. */
  sendMs: number;
  /** Max silence while its agent works. */
  silenceMs: number;
}

export const FREEBUFF_TIMINGS: FreebuffTimings = {
  pollMs: 2_000,
  sendMs: 12 * 60 * 60_000,
  silenceMs: 45 * 60_000,
};

interface Turn {
  id: string;
  abort: AbortController;
  ended: Promise<void>;
}

/**
 * A CodeDen chat answered in the Freebuff app. Freebuff's rules want a person to start and send
 * every message, so a turn shows the message to copy, waits until someone sent it there, and then
 * shows the agent's work as it happens.
 */
export class FreebuffSession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private readonly threadId: string;
  /** The Freebuff chat this one continues in, once known. */
  private chat: string | undefined;
  private turn: Turn | undefined;

  constructor(
    private readonly opts: SessionOptions,
    private readonly root: string,
    private readonly timings: FreebuffTimings,
  ) {
    this.threadId = `${opts.sessionId}:thread-root`;
    this.chat = opts.resumeToken;
    this.events.push({ type: "thread.started", thread: { id: this.threadId } });
    if (this.chat) this.events.push({ type: "session.updated", resumeToken: this.chat });
  }

  resumeToken(): string | undefined {
    return this.chat;
  }

  async send(input: UserInput): Promise<void> {
    if (this.events.isClosed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.turn) throw new ProviderSessionError("turn_running", "A turn is already running");
    const turn: Turn = {
      id: randomUUID(),
      abort: new AbortController(),
      ended: Promise.resolve(),
    };
    this.turn = turn;
    turn.ended = this.run(turn, input).then((end) => {
      // Before the event: whoever reads it may send the next message at once.
      this.turn = undefined;
      this.events.push(end);
    });
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    turn?.abort.abort();
    await turn?.ended;
  }

  async respond(requestId: string): Promise<void> {
    throw new ProviderSessionError("unknown_request", `Unknown request ${requestId}`);
  }

  async close(): Promise<void> {
    await this.interrupt();
    this.events.close();
  }

  private item(turn: Turn, item: Item, done = true): void {
    this.events.push({
      type: done ? "item.completed" : "item.started",
      threadId: this.threadId,
      turnId: turn.id,
      item,
    });
  }

  private notice(turn: Turn, level: "info" | "warning", message: string): void {
    this.item(turn, { id: randomUUID(), kind: "notice", status: "completed", level, message });
  }

  private async run(turn: Turn, input: UserInput): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    this.events.push({ type: "turn.started", ...at });
    this.item(turn, { id: randomUUID(), kind: "user_message", status: "completed", input });
    const task = `CodeDen task ${randomUUID().slice(0, 8)}`;
    this.item(turn, {
      id: randomUUID(),
      kind: "assistant_message",
      status: "completed",
      text: handOver(this.message(input, task), this.opts.cwd, this.chat !== undefined),
    });
    try {
      return await this.follow(turn, task);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { type: "turn.failed", ...at, error: { message, kind: "fatal" } };
    }
  }

  private message(input: UserInput, task: string): string {
    const files = input.attachments.flatMap((a) => ("path" in a && a.path ? [a.path] : []));
    const first = this.chat === undefined && this.opts.systemPrompt;
    return [
      `[${task}]`,
      ...(first
        ? [
            `${this.opts.systemPrompt}\n\nYou run in the Freebuff app, so CodeDen's own tools named above are not available to you. Use git and gh instead, and end with a short report of what you did.`,
          ]
        : []),
      input.text,
      ...files.map((f) => `Attached file: ${f}`),
    ].join("\n\n");
  }

  /** Wait for the message to be sent in Freebuff, then show the work until its turn ends. */
  private async follow(turn: Turn, task: string): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    const started = Date.now();
    const transcript = new FreebuffTranscript(this.root, task, this.opts.cwd, started);
    let found = false;
    let since = started;
    let problem: string | undefined;
    for (;;) {
      if (turn.abort.signal.aborted) {
        if (found) this.notice(turn, "warning", "Stopped here only. Stop it in Freebuff too.");
        return { type: "turn.interrupted", ...at, reason: "user" };
      }
      let look: ReturnType<FreebuffTranscript["look"]>;
      try {
        look = transcript.look();
        problem = undefined;
      } catch (error) {
        // A copy taken in the middle of a write; a lasting one is named when the wait ends.
        problem = error instanceof Error ? error.message : String(error);
      }
      if (look) {
        since = Date.now();
        if (!found) {
          found = true;
          this.started(turn, look.chat, look.folder);
        }
        for (const { key, done, item } of look.steps)
          this.item(turn, { ...item, id: `${turn.id}:${key}` }, done);
        if (look.usage) this.events.push({ type: "usage.updated", ...at, usage: look.usage });
        if (look.ended === "completed")
          return { type: "turn.completed", ...at, stopReason: "end_turn" };
        if (look.ended !== null) {
          const message = `Freebuff ended this with "${look.ended}". Its chat in the app says why.`;
          return {
            type: "turn.failed",
            ...at,
            error: { code: "freebuff_ended", message, kind: "fatal" },
          };
        }
      }
      if (Date.now() - since > (found ? this.timings.silenceMs : this.timings.sendMs)) {
        const why = problem ? ` CodeDen couldn't read Freebuff's chats: ${problem}` : "";
        const message = found
          ? `Freebuff went quiet. Look at its chat in the app.${why}`
          : `Nobody sent this in Freebuff.${why}`;
        const kind = found ? "fatal" : "setup";
        return { type: "turn.failed", ...at, error: { code: "freebuff_quiet", message, kind } };
      }
      await pause(this.timings.pollMs, turn.abort.signal);
    }
  }

  private started(turn: Turn, chat: string, folder: string): void {
    this.chat = chat;
    this.events.push({ type: "session.updated", resumeToken: chat });
    if (samePath(folder, this.opts.cwd)) return;
    this.notice(
      turn,
      "warning",
      `That Freebuff chat works in ${folder}, not in this session's folder ${this.opts.cwd}. Its changes won't show up here.`,
    );
  }
}

/** What the person does, with the message in a code block so it has a copy button. */
function handOver(message: string, cwd: string, again: boolean): string {
  const longest = Math.max(2, ...[...message.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const where = again
    ? "Send this in the same Freebuff chat."
    : `Open Freebuff on the folder \`${cwd}\`, start a local chat, and send this.`;
  return `${where} The answer shows up here.\n\n${fence}text\n${message}\n${fence}`;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) =>
    process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
  return norm(a) === norm(b);
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      done();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
    if (signal.aborted) end();
  });
}
