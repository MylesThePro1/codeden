import { randomUUID } from "node:crypto";
import type { AgentEvent, Item, SessionOptions, UserInput } from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError, type SessionConfigChange } from "../adapter";
import { AsyncQueue } from "../async-queue";
import type { FreecodeApp } from "./app";
import type { FreecodeMailbox, FreecodeReply } from "./mailbox";
import { DEFAULT_FREECODE_MODEL, freecodeModel, startHint } from "./models";
import { type PublishPullRequest, publishWithGh } from "./publish";
import { FreecodeTranscript } from "./transcript";

export interface FreecodeTimings {
  /** How often replies are looked for. */
  pollMs: number;
  /** How long a message may sit unclaimed before the owner is told nobody is listening. */
  claimMs: number;
  /** Max silence while it works. */
  silenceMs: number;
}

export const FREECODE_TIMINGS: FreecodeTimings = {
  pollMs: 700,
  claimMs: 15 * 60_000,
  silenceMs: 45 * 60_000,
};

interface Turn {
  id: string;
  abort: AbortController;
  ended: Promise<void>;
}

/** A CodeDen chat answered by the agent in the freecode app, through the shared folder. */
export class FreecodeSession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private readonly threadId: string;
  private readonly token: string;
  private model: string;
  private turn: Turn | undefined;

  constructor(
    private readonly opts: SessionOptions,
    private readonly mailbox: FreecodeMailbox,
    private readonly app: FreecodeApp,
    private readonly timings: FreecodeTimings,
    /** Where the app keeps its chats. */
    private readonly database: string,
    private readonly publish: PublishPullRequest = publishWithGh,
  ) {
    this.threadId = `${opts.sessionId}:thread-root`;
    this.token = opts.resumeToken ?? opts.sessionId;
    if (!/^[\w-]+$/.test(this.token)) {
      throw new ProviderSessionError("invalid_resume_token", "Not a freecode chat");
    }
    this.model = opts.model ?? DEFAULT_FREECODE_MODEL;
    this.events.push({ type: "thread.started", thread: { id: this.threadId } });
    this.events.push({ type: "session.updated", resumeToken: this.token, model: this.model });
  }

  resumeToken(): string {
    return this.token;
  }

  async configure(change: SessionConfigChange): Promise<void> {
    if (change.model === undefined) return;
    this.model = change.model ?? DEFAULT_FREECODE_MODEL;
    this.events.push({ type: "session.updated", model: this.model });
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

  private item(
    turn: Turn,
    item: Item,
    type: "item.started" | "item.completed" = "item.completed",
  ): void {
    this.events.push({
      type,
      threadId: this.threadId,
      turnId: turn.id,
      item,
    });
  }

  private warn(turn: Turn, message: string): void {
    this.item(turn, {
      id: randomUUID(),
      kind: "notice",
      status: "completed",
      level: "warning",
      message,
    });
  }

  /** Run one turn; resolves with the event that ends it. */
  private async run(turn: Turn, input: UserInput): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    let job: string | undefined;
    this.events.push({ type: "turn.started", ...at });
    this.item(turn, { id: randomUUID(), kind: "user_message", status: "completed", input });
    try {
      const history = await this.mailbox.history(this.token);
      const files = input.attachments.flatMap((a) => ("path" in a && a.path ? [a.path] : []));
      const text = [input.text, ...files.map((f) => `Attached file: ${f}`)].join("\n");
      const model = this.model;
      job = await this.mailbox.post({
        model,
        cwd: this.opts.cwd,
        ...(this.opts.ownBranch ? { branch: this.opts.ownBranch } : {}),
        ...(this.opts.systemPrompt ? { instructions: withoutTools(this.opts.systemPrompt) } : {}),
        history,
        text,
      });
      let toldOwner = false;
      if (!(await this.mailbox.listening(model))) {
        toldOwner = true;
        const opened = this.app.open() ? " CodeDen opened it, minimized." : "";
        this.warn(
          turn,
          `freecode isn't listening.${opened} ${startHint(model)} Your message is waiting.`,
        );
      }
      const outcome = await this.replies(turn, job, model, toldOwner);
      await this.mailbox.remember(this.token, [
        ...history,
        { role: "user", text },
        ...outcome.said.map((said) => ({ role: "freecode" as const, text: said })),
      ]);
      if (outcome.end === "done") {
        return { type: "turn.completed", ...at, stopReason: "end_turn" };
      }
      if (outcome.end === "stopped") return { type: "turn.interrupted", ...at, reason: "user" };
      const [code, message, kind] = outcome.end;
      return { type: "turn.failed", ...at, error: { code, message, kind } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { type: "turn.failed", ...at, error: { message, kind: "fatal" } };
    } finally {
      if (job) await this.mailbox.remove(job).catch(() => undefined);
    }
  }

  /** Show replies as they come, until the agent finishes, goes quiet or the user stops it. */
  private async replies(
    turn: Turn,
    job: string,
    model: string,
    toldOwner: boolean,
  ): Promise<{
    said: string[];
    end: "done" | "stopped" | [string, string, "setup" | "fatal" | "usage_limit"];
  }> {
    const said: string[] = [];
    const transcript = new FreecodeTranscript(this.database, job, this.opts.cwd);
    try {
      return await this.follow(turn, job, model, transcript, said, toldOwner);
    } finally {
      const usage = transcript.usage();
      if (usage) {
        this.events.push({
          type: "usage.updated",
          threadId: this.threadId,
          turnId: turn.id,
          usage,
        });
      }
      transcript.close();
    }
  }

  /** Only for a branch of CodeDen's own, so a chat can't publish the user's checkout. */
  private async openPullRequest(turn: Turn, job: string, reply: FreecodeReply): Promise<void> {
    const { ownBranch, cwd, planMode } = this.opts;
    let result: string;
    if (!ownBranch || planMode) {
      result = "NOT OPENED: this chat has no branch of its own to publish.";
    } else {
      try {
        const url = await this.publish(cwd, ownBranch, reply.title ?? ownBranch, reply.text);
        result = `OPENED ${url}`;
      } catch (error) {
        result = `NOT OPENED: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    this.item(turn, {
      id: randomUUID(),
      kind: "notice",
      status: "completed",
      level: result.startsWith("OPENED") ? "info" : "warning",
      message: result.startsWith("OPENED") ? `Pull request ${result.slice(7)}` : result,
    });
    await this.mailbox.published(job, result);
  }

  /** Show the agent's work and what it sends, as they come. */
  private async follow(
    turn: Turn,
    job: string,
    model: string,
    transcript: FreecodeTranscript,
    said: string[],
    toldOwner: boolean,
  ): Promise<{
    said: string[];
    end: "done" | "stopped" | [string, string, "setup" | "fatal" | "usage_limit"];
  }> {
    let written = "";
    let count = 0;
    let claimed = false;
    let told = toldOwner;
    let since = Date.now();
    for (;;) {
      if (turn.abort.signal.aborted) return { said, end: "stopped" };
      const replies = await this.mailbox.replies(job, count);
      if (claimed || replies.length > 0) {
        for (const { key, done, item } of transcript.steps()) {
          since = Date.now();
          if (item.kind === "assistant_message") written = item.text;
          this.item(turn, { ...item, id: `${turn.id}:${key}` }, done ? undefined : "item.started");
        }
      }
      for (const reply of replies) {
        count++;
        since = Date.now();
        if (reply.type === "pr") {
          await this.openPullRequest(turn, job, reply);
          since = Date.now();
          continue;
        }
        if (reply.type === "failed") return { said, end: ["freecode_failed", reply.text, "fatal"] };
        said.push(reply.text);
        if (reply.text !== written) {
          this.item(turn, {
            id: randomUUID(),
            kind: "assistant_message",
            status: "completed",
            text: reply.text,
          });
        }
        if (reply.type === "done") return { said, end: "done" };
      }
      const refused = claimed ? transcript.limitReached() : undefined;
      if (refused) return { said, end: ["freecode_limit", refused, "usage_limit"] };
      if (!claimed && (await this.mailbox.claimed(job))) {
        claimed = true;
        since = Date.now();
      }
      if (claimed && this.app.closed()) {
        // Its agent died with it: the message goes back in the queue instead of waiting forever.
        claimed = false;
        since = Date.now();
        await this.mailbox.release(job);
        const opened = this.app.open() ? " CodeDen opened it again, minimized." : "";
        this.warn(turn, `freecode was closed while working on this.${opened} ${startHint(model)}`);
      }
      // Still nobody listening is no failure (#659): the message stays queued for the next chat
      // that listens for this model. If the listener that was there at posting is gone, the
      // claim window passing is when the owner learns about it — told once, not repeated.
      const quiet = Date.now() - since;
      if (!claimed && !told && quiet > this.timings.claimMs) {
        if (!(await this.mailbox.listening(model))) {
          told = true;
          const opened = this.app.open() ? " CodeDen opened it, minimized." : "";
          this.warn(
            turn,
            `freecode isn't listening.${opened} ${startHint(model)} Your message is waiting.`,
          );
        } else {
          // It listens again; a later silence may still need the notice once.
          since = Date.now();
        }
      }
      if (claimed && quiet > this.timings.silenceMs) {
        const message = `${freecodeModel(model).label} went quiet. Check its chat in the freecode app; its free allowance may be used up.`;
        return { said, end: ["freecode_quiet", message, "fatal"] };
      }
      await pause(this.timings.pollMs, turn.abort.signal);
    }
  }
}

function withoutTools(systemPrompt: string): string {
  return `${systemPrompt}\n\nYou run in the freecode app, so CodeDen's own tools named above are not available to you. Commit with git, open the pull request with the helper's \`pr\` command (\`gh\` is not signed in there), and report progress with the helper.`;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}
