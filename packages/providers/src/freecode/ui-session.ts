import { randomUUID } from "node:crypto";
import type { AgentEvent, SessionOptions, UserInput } from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError, type SessionConfigChange } from "../adapter";
import { AsyncQueue } from "../async-queue";
import { FreecodeTranscript, type FreecodeStep } from "./transcript";
import { FreecodeUiDriver, type ChatHandle, type UiState } from "./ui";

interface Turn {
  id: string;
  abort: AbortController;
  ended: Promise<void>;
  chat: ChatHandle | undefined;
}

/** Why a turn ended: a finished turn, a stop, or a failure. */
type Follow = { code: string; message: string; kind: "setup" | "fatal" } | "done" | "stopped";

/** A turn counts as done once an assistant message arrived and no step came since. */
const QUIET_POLLS = 3;

/** At most this many chats the app may run at once by default. */
const MAX_CHATS = 2;

/** Map a soft state of the app's window to a turn failure code. */
const STATE_CODE: Record<string, string> = {
  signin: "freecode_signin",
  limit: "freecode_limit",
  ads: "freecode_ads",
  humancheck: "freecode_humancheck",
  inaccessible: "freecode_inaccessible",
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class FreecodeUiSession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private readonly threadId: string;
  private readonly token: string;
  private model: string;
  private turn: Turn | undefined;
  private chat: ChatHandle | undefined;
  private readonly jobId: string;

  constructor(
    private readonly opts: SessionOptions,
    private readonly driver: FreecodeUiDriver,
    private readonly database: string,
  ) {
    this.threadId = `${opts.sessionId}:thread-root`;
    this.token = opts.resumeToken ?? opts.sessionId;
    this.model = opts.model ?? "deepseek";
    this.jobId = `cd-${this.token.slice(0, 8)}`;
    this.events.push({ type: "thread.started", thread: { id: this.threadId } });
    this.events.push({ type: "session.updated", resumeToken: this.token, model: this.model });
  }

  resumeToken(): string {
    return this.token;
  }

  async configure(change: SessionConfigChange): Promise<void> {
    if (change.model === undefined) return;
    this.model = change.model ?? this.model;
    this.events.push({ type: "session.updated", model: this.model });
  }

  async send(input: UserInput): Promise<void> {
    if (this.events.isClosed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.turn) throw new ProviderSessionError("turn_running", "A turn is already running");
    const turn: Turn = {
      id: randomUUID(),
      abort: new AbortController(),
      ended: Promise.resolve(),
      chat: undefined,
    };
    this.turn = turn;
    turn.ended = this.run(turn, input).then((end) => {
      this.turn = undefined;
      this.events.push(end);
    });
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    if (turn.chat) await this.driver.stop(turn.chat).catch(() => undefined);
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

  private item(turn: Turn, step: FreecodeStep): void {
    this.events.push({
      type: step.done ? "item.completed" : "item.started",
      threadId: this.threadId,
      turnId: turn.id,
      item: step.item,
    });
  }

  private userMessage(turn: Turn, input: UserInput): void {
    this.events.push({
      type: "item.completed",
      threadId: this.threadId,
      turnId: turn.id,
      item: { id: randomUUID(), kind: "user_message", status: "completed", input },
    });
  }

  private fail(
    at: { threadId: string; turnId: string },
    code: string,
    message: string,
    kind: "setup" | "fatal",
  ): AgentEvent {
    return {
      type: "turn.failed",
      ...at,
      error: { code, message, kind },
    };
  }

  private async run(turn: Turn, input: UserInput): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    this.events.push({ type: "turn.started", ...at });
    this.userMessage(turn, input);
    try {
      // Find this session's chat, or open a new one.
      let chat = this.chat;
      if (!chat) chat = (await this.driver.findChat(this.jobId)) ?? undefined;
      const isFirst = chat === undefined;
      if (isFirst) {
        const state = await this.driver.state();
        if (state.kind !== "chat") return this.fail(at, STATE_CODE[state.kind] ?? "freecode_unavailable", state.reason ?? state.kind, "setup");
        // At most this many chats may run at once.
        const running = await this.driver.chatCount();
        if (running >= MAX_CHATS) {
          return this.fail(at, "freecode_chat_limit", `At most ${MAX_CHATS} running chats by default.`, "setup");
        }
        chat = await this.driver.newChat();
      }
      if (!chat) throw new Error("No chat for this session");
      this.chat = chat;
      turn.chat = chat;

      // The app's window must be the chat, and the chat must be ready for this model.
      const state = await this.driver.state();
      if (state.kind !== "chat") return this.fail(at, STATE_CODE[state.kind] ?? "freecode_unavailable", state.reason ?? state.kind, "setup");
      const model = await this.driver.checkModel(chat, this.model);
      if (!model.ok) return this.fail(at, "freecode_wrong_model", model.reason ?? "wrong model", "setup");
      const access = await this.driver.checkFullAccess(chat);
      if (!access.ok) return this.fail(at, "freecode_no_full_access", access.reason ?? "Full access is off", "setup");

      // The first message names the worktree folder and the CodeDen job id, so later turns find
      // this session's chat.
      const message = isFirst
        ? `CodeDen job: ${this.jobId}\nWork only in this folder: ${this.opts.cwd}\n\n${input.text}`
        : input.text;
      await this.driver.typeMessage(chat, message);
      await this.driver.send(chat);

      const follow = await this.follow(turn);
      if (follow === "done") return { type: "turn.completed", ...at, stopReason: "end_turn" };
      if (follow === "stopped") return { type: "turn.interrupted", ...at, reason: "user" };
      return {
        type: "turn.failed",
        ...at,
        error: { code: follow.code, message: follow.message, kind: follow.kind },
      };
    } catch (error) {
      const st = await this.driver.state().catch(() => ({ kind: "chat" } as UiState));
      if (st.kind !== "chat") {
        return this.fail(at, STATE_CODE[st.kind] ?? "freecode_unavailable", st.reason ?? st.kind, "setup");
      }
      return {
        type: "turn.failed",
        ...at,
        error: { message: error instanceof Error ? error.message : String(error), kind: "fatal" },
      };
    }
  }

  /** Stream the chat's steps until the engine marks the turn finished. */
  private async follow(turn: Turn): Promise<Follow> {
    const transcript = new FreecodeTranscript(this.database, this.jobId, this.opts.cwd);
    let quiet = 0;
    try {
      for (;;) {
        if (turn.abort.signal.aborted) return "stopped";
        const steps = transcript.steps();
        for (const step of steps) {
          this.item(turn, step);
        }
        if (steps.length > 0) {
          quiet = 0;
        } else {
          quiet++;
          if (quiet >= QUIET_POLLS) return "done";
        }
        // A soft state in the app's window stops the turn without touching it.
        const state = await this.driver.state().catch(() => ({ kind: "chat" } as UiState));
        if (state.kind !== "chat") {
          return {
            code: STATE_CODE[state.kind] ?? "freecode_unavailable",
            message: state.reason ?? state.kind,
            kind: "setup",
          };
        }
        if (quiet > 60_000) {
          return {
            code: "freecode_quiet",
            message: "The freecode agent went quiet. Check its chat in the freecode app.",
            kind: "fatal",
          };
        }
        await sleep(700);
      }
    } finally {
      transcript.close();
    }
  }
}
