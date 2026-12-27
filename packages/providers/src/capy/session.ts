import { randomUUID } from "node:crypto";
import type { AgentEvent, Item, SessionOptions, UserInput } from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError, type SessionConfigChange } from "../adapter";
import { AsyncQueue } from "../async-queue";
import { toolOutput } from "../util/text";
import {
  CapyApiError,
  type CapyClient,
  CapyRateLimitError,
  type CapyStreamFrame,
  CapyUnauthorizedError,
} from "./client";
import { CAPY_MODEL_ID } from "./models";

export interface CapyTimings {
  /** Wait before opening a stream that ended early again. */
  reconnectMs: number;
  /** Max silence while its agent works (heartbeats don't count). */
  silenceMs: number;
}

export const CAPY_TIMINGS: CapyTimings = { reconnectMs: 1_000, silenceMs: 45 * 60_000 };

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

  constructor(
    private readonly opts: SessionOptions,
    private readonly client: CapyClient,
    private readonly deviceId: string,
    private readonly timings: CapyTimings = CAPY_TIMINGS,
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
      const after = await this.post(input);
      if (turn.stopped) {
        if (this.capyId) await this.client.interrupt(this.capyId).catch(() => undefined);
        return { type: "turn.interrupted", ...at, reason: "user" };
      }
      const failed = await this.follow(turn, after);
      if (turn.stopped) return { type: "turn.interrupted", ...at, reason: "user" };
      if (failed) return { type: "turn.failed", ...at, error: { message: failed, kind: "fatal" } };
      return { type: "turn.completed", ...at, stopReason: "end_turn" };
    } catch (error) {
      if (turn.stopped) return { type: "turn.interrupted", ...at, reason: "user" };
      return { type: "turn.failed", ...at, error: turnError(error) };
    }
  }

  /** Give Capy the message. Returns the event to read the thread from, if it is an old one. */
  private async post(input: UserInput): Promise<string | undefined> {
    const files = input.attachments.flatMap((a) => ("path" in a && a.path ? [a.path] : []));
    const message = [input.text, ...files.map((f) => `Attached file: ${f}`)].join("\n");
    const modelId = this.model ?? CAPY_MODEL_ID;
    if (this.capyId) return (await this.client.sendMessage(this.capyId, message, modelId)).id;
    const thread = await this.client.createThread({
      message: this.opts.systemPrompt
        ? `${withoutTools(this.opts.systemPrompt)}\n\n${message}`
        : message,
      modelId,
      deviceId: this.deviceId,
      workspaceRoot: this.opts.cwd,
    });
    this.capyId = thread.id;
    this.events.push({ type: "session.updated", resumeToken: thread.id });
    return undefined;
  }

  /**
   * Show the thread's work until its run ends; resolves with why it failed, if it did. The
   * stream stays open between runs and may drop during one, so its own end means nothing.
   */
  private async follow(turn: Turn, after: string | undefined): Promise<string | undefined> {
    const capyId = this.capyId as string;
    const seen = new Set<string>();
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
            if (data.phase === "end" && working) return undefined;
          } else if (frame.event === "status" && data.threadId === capyId) {
            if (data.status === "working") working = true;
            if (data.status === "failed")
              return "The Capy thread failed. Open it in Capy to see why.";
            if (data.status === "idle" && working) return undefined;
          }
        }
      } catch (error) {
        if (turn.stopped) return undefined;
        if (turn.abort.signal.aborted) return "Capy went quiet. Look at its thread in Capy.";
        // A dropped connection picks up after the last event; a refusal does not go away.
        const dropped =
          error instanceof TypeError || (error instanceof CapyApiError && error.status === 503);
        if (!dropped) throw error;
      } finally {
        clearTimeout(quiet);
      }
      if (turn.stopped) return undefined;
      if (Date.now() - since > this.timings.silenceMs)
        return "Capy went quiet. Look at its thread in Capy.";
      await new Promise((done) => setTimeout(done, this.timings.reconnectMs));
    }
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

function turnError(error: unknown): Extract<AgentEvent, { type: "turn.failed" }>["error"] {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof CapyUnauthorizedError) return { message, kind: "auth" };
  if (error instanceof CapyRateLimitError)
    return {
      message,
      kind: "usage_limit",
      retryAt: new Date(Date.now() + error.retryAfterMs).toISOString(),
    };
  return { message, kind: "fatal" };
}

function withoutTools(systemPrompt: string): string {
  return `${systemPrompt}\n\nYou run in Capy, so CodeDen's own tools named above are not available to you. Use git and gh instead, and end with a short report of what you did.`;
}
