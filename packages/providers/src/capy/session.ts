import { randomUUID } from "node:crypto";
import type { AgentEvent, Item, SessionOptions, UserInput } from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError, type SessionConfigChange } from "../adapter";
import { AsyncQueue } from "../async-queue";
import { type Pacer, pause } from "../util/pacer";
import { toolOutput } from "../util/text";
import {
  CapyApiError,
  type CapyClient,
  CapyModelRejectedError,
  CapyRateLimitError,
  type CapyStreamFrame,
  CapyUnauthorizedError,
} from "./client";
import { CAPY_MODEL_ID, capyHandSentModel } from "./models";

export interface CapyTimings {
  /** Wait before opening a stream that ended early again. */
  reconnectMs: number;
  /** Max silence while its agent works (heartbeats don't count). */
  silenceMs: number;
  /** How often Capy is asked whether the person sent the message. */
  pollMs: number;
  /** Max wait for the person to send the message in Capy. */
  sendMs: number;
}

export const CAPY_TIMINGS: CapyTimings = {
  reconnectMs: 1_000,
  silenceMs: 45 * 60_000,
  pollMs: 5_000,
  sendMs: 12 * 60 * 60_000,
};

interface Turn {
  id: string;
  abort: AbortController;
  stopped: boolean;
  ended: Promise<void>;
}

type Data = Record<string, unknown>;

function frameData(frame: CapyStreamFrame): Data {
  try {
    const data: unknown = JSON.parse(frame.data);
    return data && typeof data === "object" ? (data as Data) : {};
  } catch {
    return {};
  }
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** A CodeDen chat run by a Capy thread on the user's own paired computer. */
export class CapySession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private readonly threadId: string;
  /** The Capy thread, once it exists. */
  private capyId: string | undefined;
  private model: string | undefined;
  private turn: Turn | undefined;
  /** Capy refused an automatic message for this chat's model. */
  private refused = false;

  constructor(
    private readonly opts: SessionOptions,
    private readonly client: CapyClient,
    /** Finds this computer in Capy; only a thread CodeDen starts itself needs it. */
    private readonly device: () => Promise<string>,
    private readonly timings: CapyTimings = CAPY_TIMINGS,
    /** Set when the user has Capy's permission to send to its ad-funded models automatically. */
    private readonly automatic?: Pacer,
  ) {
    this.threadId = `${opts.sessionId}:thread-root`;
    this.capyId = opts.resumeToken;
    this.model = opts.model;
    this.events.push({ type: "thread.started", thread: { id: this.threadId } });
    this.events.push({
      type: "session.updated",
      ...(this.capyId ? { resumeToken: this.capyId } : {}),
      model: this.model ?? CAPY_MODEL_ID,
    });
  }

  resumeToken(): string | undefined {
    return this.capyId;
  }

  async configure(change: SessionConfigChange): Promise<void> {
    if (change.model === undefined) return;
    this.model = change.model ?? undefined;
    this.refused = false;
    this.events.push({ type: "session.updated", model: this.model ?? CAPY_MODEL_ID });
  }

  async send(input: UserInput): Promise<void> {
    if (this.events.isClosed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.turn) throw new ProviderSessionError("turn_running", "A turn is already running");
    const turn: Turn = {
      id: randomUUID(),
      abort: new AbortController(),
      stopped: false,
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
    if (!turn) return;
    turn.stopped = true;
    // A thread still being created has nothing to stop yet; `run` stops it once it exists.
    if (this.capyId) await this.client.interrupt(this.capyId).catch(() => undefined);
    turn.abort.abort();
    await turn.ended;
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

  private async run(turn: Turn, input: UserInput): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    this.events.push({ type: "turn.started", ...at });
    this.item(turn, { id: randomUUID(), kind: "user_message", status: "completed", input });
    try {
      const name = capyHandSentModel(this.model);
      if (name && !(await this.allowed(turn))) return await this.handSent(turn, input, name);
      let after: string | undefined;
      try {
        after = turn.stopped ? undefined : await this.post(input);
      } catch (error) {
        if (!name || !(error instanceof CapyModelRejectedError)) throw error;
        this.refused = true;
        this.item(turn, {
          id: randomUUID(),
          kind: "notice",
          status: "completed",
          level: "warning",
          message: `Capy hasn't opened ${name} to automatic messages on this account yet, so send this one yourself. Capy says: ${error.message}`,
        });
        return await this.handSent(turn, input, name);
      }
      if (turn.stopped) {
        if (this.capyId) await this.client.interrupt(this.capyId).catch(() => undefined);
        return { type: "turn.interrupted", ...at, reason: "user" };
      }
      return this.end(turn, await this.follow(turn, after));
    } catch (error) {
      if (turn.stopped) return { type: "turn.interrupted", ...at, reason: "user" };
      return { type: "turn.failed", ...at, error: turnError(error) };
    }
  }

  /** Whether to give an ad-funded model's message to Capy ourselves; waits for the pace. */
  private async allowed(turn: Turn): Promise<boolean> {
    if (!this.automatic || this.refused) return false;
    return (await this.automatic.take(turn.abort.signal)) || turn.stopped;
  }

  private end(turn: Turn, failed: string | undefined): AgentEvent {
    const at = { threadId: this.threadId, turnId: turn.id };
    this.automatic?.rest();
    if (turn.stopped) return { type: "turn.interrupted", ...at, reason: "user" };
    if (failed) return { type: "turn.failed", ...at, error: { message: failed, kind: "fatal" } };
    return { type: "turn.completed", ...at, stopReason: "end_turn" };
  }

  /** A turn the person sends in Capy's own app: show what to send, find it there, follow it. */
  private async handSent(turn: Turn, input: UserInput, model: string): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    const mark = `[CodeDen task ${randomUUID().slice(0, 8)}]`;
    const message = `${mark}\n\n${this.message(input, this.capyId === undefined)}`;
    this.item(turn, {
      id: randomUUID(),
      kind: "assistant_message",
      status: "completed",
      text: handOver(message, model, this.opts.cwd, this.capyId),
    });
    const sent = await this.waitUntilSent(turn, mark);
    if (turn.stopped) return { type: "turn.interrupted", ...at, reason: "user" };
    if (!sent) {
      const message = "Nobody sent this in Capy.";
      return {
        type: "turn.failed",
        ...at,
        error: { code: "capy_not_sent", message, kind: "setup" },
      };
    }
    if (this.capyId !== sent.thread) {
      this.capyId = sent.thread;
      this.events.push({ type: "session.updated", resumeToken: sent.thread });
    }
    return this.end(turn, await this.follow(turn, undefined, sent.before));
  }

  /** The thread the marked message was sent in, and every entry up to it. */
  private async waitUntilSent(
    turn: Turn,
    mark: string,
  ): Promise<{ thread: string; before: Set<string> } | null> {
    const until = Date.now() + this.timings.sendMs;
    let known: Set<string> | undefined;
    while (Date.now() < until && !turn.stopped) {
      let wait = this.timings.pollMs;
      try {
        const threads = this.capyId ? [this.capyId] : await this.newThreads(known);
        for (const thread of threads) {
          const messages = await this.client.listMessages(thread);
          const i = messages.findIndex((m) => m.source === "user" && m.text.includes(mark));
          if (i >= 0) return { thread, before: new Set(messages.slice(0, i + 1).map((m) => m.id)) };
          // A thread without its first message yet is looked at again.
          if (messages.length > 0 && !this.capyId) known = (known ?? new Set()).add(thread);
        }
      } catch (error) {
        if (error instanceof CapyRateLimitError) wait = Math.max(wait, error.retryAfterMs);
        else if (!isDropped(error)) throw error;
      }
      await pause(wait, turn.abort.signal);
    }
    return null;
  }

  private async newThreads(known: ReadonlySet<string> | undefined): Promise<string[]> {
    const recent = Date.now() - this.timings.sendMs;
    return (await this.client.listThreads())
      .filter((t) => !known?.has(t.id) && !(t.createdAt && Date.parse(t.createdAt) < recent))
      .map((t) => t.id);
  }

  private message(input: UserInput, first: boolean): string {
    const files = input.attachments.flatMap((a) => ("path" in a && a.path ? [a.path] : []));
    const message = [input.text, ...files.map((f) => `Attached file: ${f}`)].join("\n");
    if (!first) return message;
    // Capy starts the agent in an empty folder of its own, so it has to be told where the work is.
    const folder = `Work only in this folder on this computer, with absolute paths: ${this.opts.cwd}\nThe folder you start in is empty and not part of the task.`;
    const rules = this.opts.systemPrompt ? [withoutTools(this.opts.systemPrompt)] : [];
    return [...rules, folder, message].join("\n\n");
  }

  /** Give Capy the message. Returns the event to read the thread from, if it is an old one. */
  private async post(input: UserInput): Promise<string | undefined> {
    const message = this.message(input, this.capyId === undefined);
    const modelId = this.model ?? CAPY_MODEL_ID;
    if (this.capyId) return (await this.client.sendMessage(this.capyId, message, modelId)).id;
    const thread = await this.client.createThread({
      message,
      modelId,
      deviceId: await this.device(),
    });
    this.capyId = thread.id;
    this.events.push({ type: "session.updated", resumeToken: thread.id });
    return undefined;
  }

  /**
   * Show the thread's work until its run ends; resolves with why it failed, if it did. The
   * stream stays open between runs and may drop during one, so its own end means nothing.
   * `before` holds the entries older than a hand-sent message, which the stream replays.
   */
  private async follow(
    turn: Turn,
    after: string | undefined,
    before?: ReadonlySet<string>,
  ): Promise<string | undefined> {
    const capyId = this.capyId as string;
    const seen = new Set<string>(before);
    let cursor = after;
    let working = false;
    let since = Date.now();
    for (;;) {
      const quiet = setTimeout(
        () => turn.abort.abort(),
        Math.max(0, since + this.timings.silenceMs - Date.now()),
      );
      try {
        for await (const frame of this.client.stream(capyId, turn.abort.signal, cursor)) {
          if (frame.event === "heartbeat") continue;
          since = Date.now();
          quiet.refresh();
          if (frame.id) cursor = frame.id;
          const data = frameData(frame);
          if (frame.event === "error") return text(data.message) || "Capy reported an error";
          if (frame.event === "transcript") {
            const id = text(data.id) || frame.id || randomUUID();
            if (seen.has(id)) continue;
            seen.add(id);
            if (data.source === "assistant" || data.source === "tool") {
              working = true;
              this.show(turn, id, data);
            }
          } else if (frame.event === "run") {
            if (data.phase === "start") working = true;
            if (data.phase === "end" && working && !(await this.waits(capyId))) return undefined;
          } else if (frame.event === "status" && data.threadId === capyId) {
            if (data.status === "working") working = true;
            if (data.status === "failed")
              return "The Capy thread failed. Open it in Capy to see why.";
            if (data.status === "idle" && working) return undefined;
            // A quick run can end before it was found; nothing says so again.
            if (data.status === "idle" && before) {
              const rest = (await this.client.listMessages(capyId)).filter((m) => !seen.has(m.id));
              if (rest.some((m) => m.source === "assistant")) {
                for (const m of rest) if (m.source !== "user") this.show(turn, m.id, { ...m });
                return undefined;
              }
            }
          }
        }
      } catch (error) {
        if (turn.stopped) return undefined;
        if (turn.abort.signal.aborted) return "Capy went quiet. Look at its thread in Capy.";
        // A dropped connection picks up after the last event; a refusal does not go away.
        if (!isDropped(error)) throw error;
      } finally {
        clearTimeout(quiet);
      }
      if (turn.stopped) return undefined;
      if (Date.now() - since > this.timings.silenceMs)
        return "Capy went quiet. Look at its thread in Capy.";
      await new Promise((done) => setTimeout(done, this.timings.reconnectMs));
    }
  }

  /**
   * Whether the thread goes on by itself: a run also ends when the agent waits for a command it
   * left running, and Capy starts the next run once that is done.
   */
  private async waits(capyId: string): Promise<boolean> {
    for (let i = 0; i < 5; i++) {
      const thread = await this.client.getThread(capyId).catch(() => undefined);
      // Waiting for a person's answer ends the turn: they answer with the next message.
      if (thread?.status === "waiting") return !thread.needsYou;
      if (thread?.status !== "working") return false;
      await new Promise((done) => setTimeout(done, this.timings.pollMs));
    }
    return true;
  }

  private show(turn: Turn, id: string, data: Data): void {
    const key = `${turn.id}:${id}`;
    const said = text(data.text);
    if (data.source === "assistant") {
      if (said)
        this.item(turn, { id: key, kind: "assistant_message", status: "completed", text: said });
      return;
    }
    const name = text(data.tool) || "tool";
    this.item(turn, {
      id: key,
      kind: "tool_call",
      toolKind: "other",
      status: "completed",
      toolName: name,
      title: name,
      input: {},
      ...(said ? { output: toolOutput(said) } : {}),
    });
  }
}

function isDropped(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof CapyApiError && error.status === 503);
}

/** Browsers and servers cut very long addresses; a longer message is copied instead. */
const MAX_LINK = 6_000;

function handOver(message: string, model: string, cwd: string, thread: string | undefined): string {
  const longest = Math.max(2, ...[...message.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const link = `https://capy.ai/new?prompt=${encodeURIComponent(message)}`;
  const where = thread
    ? "Send this in the same Capy thread."
    : `${
        link.length <= MAX_LINK
          ? `[Open this in Capy](${link})`
          : "[Open Capy](https://capy.ai/new), paste the message below"
      }, choose this computer, the folder \`${cwd}\` and **${model} (free with ads)**, then press send.`;
  return `${where} The answer shows up here.\n\n${fence}text\n${message}\n${fence}`;
}

function turnError(error: unknown): Extract<AgentEvent, { type: "turn.failed" }>["error"] {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof CapyUnauthorizedError) return { message, kind: "auth" };
  if (error instanceof CapyRateLimitError)
    return {
      message,
      kind: "usage_limit",
      retryAt: new Date(Date.now() + error.retryAfterMs).toISOString(),
    };
  if (error instanceof ProviderSessionError) return { code: error.code, message, kind: "setup" };
  return { message, kind: "fatal" };
}

function withoutTools(systemPrompt: string): string {
  return `${systemPrompt}\n\nYou run in Capy, so CodeDen's own tools named above are not available to you. Use git and gh instead, and end with a short report of what you did.`;
}
