import { randomUUID } from "node:crypto";
import type { AgentEvent, SessionOptions, UserInput } from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError, type SessionConfigChange } from "../adapter";
import { AsyncQueue } from "../async-queue";
import { type CapyClient, CapyRateLimitError, CapyUnauthorizedError } from "./client";
import { CAPY_MODEL_ID } from "./models";

/** One frame of Capy's thread stream (SSE): `event: <name>` and a `data:` line. */
interface StreamFrame {
  event: string;
  data: string;
}

/** A turn's scope on the event stream: `threadId` and `turnId`. */
interface TurnScope {
  threadId: string;
  turnId: string;
}

/** A frame's `data:` JSON, or undefined when it isn't JSON. */
function frameData(frame: StreamFrame): Record<string, unknown> | undefined {
  try {
    return JSON.parse(frame.data) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export class CapySession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private threadId: string | undefined;
  private model: string | undefined;
  private turnRunning = false;
  private stopped = false;
  /** The stream's AbortController of the turn in progress, so an interrupt stops the stream. */
  private turnAbort: AbortController | undefined;

  constructor(
    private readonly opts: SessionOptions,
    private readonly client: CapyClient,
    private readonly deviceId: string,
  ) {
    this.threadId = opts.resumeToken;
    this.model = opts.model;
    if (this.threadId) {
      this.events.push({ type: "thread.started", thread: { id: this.threadId } });
      this.events.push({
        type: "session.updated",
        resumeToken: this.threadId,
        ...(this.model ? { model: this.model } : {}),
      });
    }
  }

  resumeToken(): string | undefined {
    return this.threadId;
  }

  async configure(change: SessionConfigChange): Promise<void> {
    if (change.model === undefined) return;
    this.model = change.model ?? undefined;
    if (this.model) this.events.push({ type: "session.updated", model: this.model });
  }

  async send(input: UserInput): Promise<void> {
    if (this.events.isClosed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.turnRunning)
      throw new ProviderSessionError("turn_running", "A turn is already running");
    this.turnRunning = true;
    try {
      let threadId = this.threadId;
      if (!threadId) {
        threadId = await this.createThread(input.text);
        this.threadId = threadId;
        this.events.push({ type: "thread.started", thread: { id: threadId } });
      } else {
        await this.client.sendMessage(threadId, input.text);
      }
      const turnId = randomUUID();
      const at: TurnScope = { threadId, turnId };
      this.push({ type: "turn.started", ...at });
      const itemId = randomUUID();
      this.push({
        type: "item.started",
        ...at,
        item: { id: itemId, kind: "user_message", status: "in_progress", input },
      });
      this.push({
        type: "item.completed",
        ...at,
        item: { id: itemId, kind: "user_message", status: "completed", input },
      });
      await this.runTurn(at);
    } finally {
      this.turnRunning = false;
    }
  }

  async interrupt(): Promise<void> {
    if (this.turnRunning) this.stopped = true;
    const threadId = this.threadId;
    if (!threadId) return;
    try {
      await this.client.interrupt(threadId);
    } catch {
      // The thread may already be gone.
    }
    this.turnAbort?.abort();
  }

  async respond(): Promise<void> {
    throw new ProviderSessionError("unknown_request", "Unknown request");
  }

  async close(): Promise<void> {
    await this.interrupt();
    this.events.close();
  }

  private push(ev: AgentEvent): void {
    this.events.push(ev);
  }

  /** Create the thread for the first message, in the session's cwd on a dock. */
  private async createThread(message: string): Promise<string> {
    const thread = await this.client.createThread({
      message,
      modelId: this.model ?? CAPY_MODEL_ID,
      deviceId: this.deviceId,
      workspaceRoot: this.opts.cwd,
    });
    return thread.id;
  }

  /**
   * Consume the thread's stream: assistant text becomes deltas of one assistant message
   * item, a transcript snapshot completes it, and the turn ends when the stream does.
   */
  private async runTurn(at: TurnScope): Promise<void> {
    const ac = new AbortController();
    this.turnAbort = ac;
    let text = "";
    let assistantId: string | undefined;
    try {
      for await (const frame of this.client.stream(at.threadId, ac.signal)) {
        if (frame.event === "assistant") {
          const d = frameData(frame);
          if (!d || typeof d.text !== "string") continue;
          if (!assistantId) {
            assistantId = randomUUID();
            this.push({
              type: "item.started",
              ...at,
              item: { id: assistantId, kind: "assistant_message", status: "in_progress", text: "" },
            });
          }
          this.push({
            type: "item.delta",
            ...at,
            itemId: assistantId,
            delta: { type: "text", text: d.text },
          });
          text += d.text;
        } else if (frame.event === "transcript") {
          const d = frameData(frame);
          if (d && d.source === "assistant" && typeof d.text === "string") {
            if (assistantId) {
              this.push({
                type: "item.completed",
                ...at,
                item: { id: assistantId, kind: "assistant_message", status: "completed", text },
              });
              assistantId = undefined;
            }
          }
        } else if (frame.event === "error") {
          const d = frameData(frame);
          this.push({
            type: "turn.failed",
            ...at,
            error: {
              message: d && typeof d.message === "string" ? d.message : "Capy error",
              kind: "fatal",
            },
          });
          return;
        } else if (frame.event === "done" || frame.event === "run") {
          break;
        }
        if (this.stopped) break;
      }
    } catch (e) {
      if (!this.stopped) {
        if (e instanceof CapyUnauthorizedError) {
          this.push({
            type: "turn.failed",
            ...at,
            error: { message: e.message, kind: "auth" },
          });
          return;
        }
        if (e instanceof CapyRateLimitError) {
          // On a usage limit the turn fails and comes back at `retryAt`.
          this.push({
            type: "turn.failed",
            ...at,
            error: {
              message: e.message,
              kind: "usage_limit",
              retryAt: new Date(Date.now() + e.retryAfterMs).toISOString(),
            },
          });
          return;
        }
        const msg = e instanceof Error ? e.message : String(e);
        this.push({
          type: "turn.failed",
          ...at,
          error: { message: msg, kind: "fatal" },
        });
        return;
      }
      // An interrupt aborted the stream: the turn ends as interrupted.
    }
    if (this.stopped) {
      this.push({ type: "turn.interrupted", ...at, reason: "user" });
      return;
    }
    if (assistantId) {
      this.push({
        type: "item.completed",
        ...at,
        item: { id: assistantId, kind: "assistant_message", status: "completed", text },
      });
    }
    this.push({ type: "turn.completed", ...at, stopReason: "end_turn" });
  }
}
