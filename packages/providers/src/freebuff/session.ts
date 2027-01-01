import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { AgentEvent, Item, SessionOptions, UserInput } from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError } from "../adapter";
import { AsyncQueue } from "../async-queue";
import { type Pacer, pause } from "../util/pacer";
import type { FreebuffCli } from "./cli";
import { FreebuffCliChat } from "./cli-chat";
import { FREEBUFF_SELECTED_MODEL_ID } from "./menu";
import { type FreebuffLook, FreebuffTranscript } from "./transcript";

export interface FreebuffTimings {
  /** How often Freebuff's chats are looked at. */
  pollMs: number;
  /** Max wait for the person to send the message in Freebuff. */
  sendMs: number;
  /** Max wait for a message CodeDen sent through the CLI to show up in its chat. */
  cliSendMs: number;
  /** Max silence while its agent works. */
  silenceMs: number;
}

export const FREEBUFF_TIMINGS: FreebuffTimings = {
  pollMs: 2_000,
  sendMs: 12 * 60 * 60_000,
  cliSendMs: 5 * 60_000,
  silenceMs: 45 * 60_000,
};

/** What a session needs to send by itself, through Freebuff's own CLI. */
export interface FreebuffAutomatic {
  /** Where the CLI keeps its chats. */
  root: string;
  open(cwd: string, chat: string | undefined): FreebuffCli;
  pacer: Pacer;
}

/** Chats in the CLI and in the app are kept apart, so a chat's name says whose it is. */
const CLI_CHAT = "cli:";

/**
 * How many times CodeDen types the message before the turn fails: on a loaded machine the app can
 * show its ready prompt yet never take what was typed into it, so the first try comes to nothing.
 */
const SEND_ATTEMPTS = 3;

interface Turn {
  id: string;
  abort: AbortController;
  ended: Promise<void>;
}

/**
 * A CodeDen chat answered by Freebuff. Its public rules want a person to send every message, so by
 * default a turn shows the message to copy and waits until someone sent it in the app. A user with
 * Freebuff's permission can turn on automatic sending: then CodeDen types it into Freebuff's own
 * CLI, at a slow pace. Either way the agent's work shows here as it happens.
 */
export class FreebuffSession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private readonly threadId: string;
  /** The Freebuff chat this one continues in, once known. */
  private chat: string | undefined;
  private turn: Turn | undefined;
  /** The real model last reported for this session, when one was resolved. */
  private reportedModel: string | undefined;

  constructor(
    private readonly opts: SessionOptions,
    private readonly root: string,
    private readonly timings: FreebuffTimings,
    private readonly automatic?: FreebuffAutomatic,
    /** The model Freebuff's own /model menu had selected when it was last read. */
    private readonly selectedModel?: () => string | undefined,
  ) {
    this.threadId = `${opts.sessionId}:thread-root`;
    const byCli = opts.resumeToken?.startsWith(CLI_CHAT) === true;
    // A chat of the other kind can't be continued here; its work is still in the folder.
    if (byCli === (automatic !== undefined)) this.chat = opts.resumeToken;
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

  /**
   * Report the model Freebuff actually runs, in place of the `freebuff` placeholder, so usage is
   * recorded and priced against that model. Unknown stays unreported: it is never guessed.
   */
  private announceModel(model: string | undefined): void {
    if (!model || model === FREEBUFF_SELECTED_MODEL_ID) return;
    if (model === this.opts.model || model === this.reportedModel) return;
    this.reportedModel = model;
    this.events.push({ type: "session.updated", model });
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
    if (this.automatic) return await this.runCli(turn, this.message(input, task), task);
    this.announceModel(this.selectedModel?.());
    const chosen = this.opts.model;
    if (chosen && chosen !== FREEBUFF_SELECTED_MODEL_ID)
      this.notice(
        turn,
        "warning",
        `CodeDen can only pick a model in Freebuff's CLI (automatic sending). Choose ${chosen} in Freebuff's own /model menu; this goes with whatever Freebuff has selected.`,
      );
    this.item(turn, {
      id: randomUUID(),
      kind: "assistant_message",
      status: "completed",
      text: handOver(this.message(input, task), this.opts.cwd, this.chat !== undefined),
    });
    try {
      return await this.follow(
        turn,
        new FreebuffTranscript(this.root, task, this.opts.cwd, Date.now()),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { type: "turn.failed", ...at, error: { message, kind: "fatal" } };
    }
  }

  /** Type the message into Freebuff's CLI and follow it there. */
  private async runCli(turn: Turn, message: string, task: string): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    const auto = this.automatic as FreebuffAutomatic;
    const signal = turn.abort.signal;
    const clear = await auto.pacer.take(signal, (ms) =>
      this.notice(turn, "info", `Freebuff rests between messages. Sending in ${seconds(ms)}.`),
    );
    if (!clear) return { type: "turn.interrupted", ...at, reason: "user" };
    const fail = (code: string, message: string): AgentEvent => ({
      type: "turn.failed",
      ...at,
      error: { code, message, kind: "setup" },
    });
    let cli: FreebuffCli | undefined;
    try {
      const chat = new FreebuffCliChat(auto.root, task, this.opts.cwd, Date.now());
      for (let attempt = 1; ; attempt++) {
        cli = auto.open(this.opts.cwd, this.chat?.slice(CLI_CHAT.length));
        if (!(await cli.waitReady(signal)))
          return fail(
            "freebuff_not_ready",
            `Freebuff's CLI wasn't ready. It says: ${cli.lastLines()}`,
          );
        const chosen = this.opts.model;
        if (chosen && chosen !== FREEBUFF_SELECTED_MODEL_ID) {
          const picked = await cli.chooseModel(chosen, signal);
          if (!picked.ok) {
            const offered = picked.menu.models.map((m) => m.name).join(", ") || "nothing";
            const why =
              picked.reason === "unopened"
                ? "Its model menu never opened."
                : picked.reason === "empty"
                  ? "Its model menu showed no models."
                  : `It offers: ${offered}.`;
            return fail(
              "freebuff_model_missing",
              `CodeDen couldn't pick ${chosen} in Freebuff's own /model menu. ${why}`,
            );
          }
        }
        this.announceModel(
          chosen && chosen !== FREEBUFF_SELECTED_MODEL_ID ? chosen : this.selectedModel?.(),
        );
        const sent = await cli.send(message, signal);
        if (signal.aborted) return { type: "turn.interrupted", ...at, reason: "user" };
        if (!sent)
          return fail(
            "freebuff_not_ready",
            `Freebuff's CLI wasn't ready. It says: ${cli.lastLines()}`,
          );
        const end = await this.follow(turn, chat, cli);
        // A quiet turn whose chat never showed the message means the app didn't take it: try
        // again, in a fresh CLI run, before giving up.
        const taken =
          end.type !== "turn.failed" ||
          end.error.code !== "freebuff_quiet" ||
          end.error.kind !== "setup";
        if (taken || attempt >= SEND_ATTEMPTS) return end;
        this.notice(
          turn,
          "warning",
          `Freebuff didn't take the message. Trying again (${attempt} of ${SEND_ATTEMPTS - 1} retries).`,
        );
        cli.stop();
        cli = undefined;
      }
    } catch (error) {
      return fail("freebuff_cli", error instanceof Error ? error.message : String(error));
    } finally {
      for (const ad of cli?.ads() ?? []) this.notice(turn, "info", `Ad from Freebuff: ${ad}`);
      cli?.stop();
      auto.pacer.rest();
    }
  }

  private message(input: UserInput, task: string): string {
    const files = input.attachments.flatMap((a) => ("path" in a && a.path ? [a.path] : []));
    const first = this.chat === undefined && this.opts.systemPrompt;
    return [
      `[${task}]`,
      ...(first
        ? [
            `${this.opts.systemPrompt}\n\nYou run in Freebuff, so CodeDen's own tools named above are not available to you. Do what they would yourself, with git and gh: open pull requests with \`gh pr create\`, and when a message asks for a tool you don't have, do its equivalent. End every turn with a short report of what you did and assumed — it stands in for \`finish\`.${this.automatic ? " Nobody can answer questions while you work: decide yourself instead of asking." : ""}`,
          ]
        : []),
      input.text,
      ...files.map((f) => `Attached file: ${f}`),
    ].join("\n\n");
  }

  /**
   * Wait for the message to show up in Freebuff, then show the work until its turn ends. `cli` is
   * set when CodeDen sent it: the message is there within moments then, or something is wrong.
   */
  private async follow(
    turn: Turn,
    transcript: { look(): FreebuffLook | undefined },
    cli?: FreebuffCli,
  ): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    const started = Date.now();
    let found = false;
    let since = started;
    let problem: string | undefined;
    for (;;) {
      if (turn.abort.signal.aborted) {
        if (found && !cli)
          this.notice(turn, "warning", "Stopped here only. Stop it in Freebuff too.");
        return { type: "turn.interrupted", ...at, reason: "user" };
      }
      // Before anything else: what Freebuff's admission put up when the send can't go out.
      // The picked model has no hours, or Freebuff is asking before it spends any — either
      // way the chat never starts, so waiting it out only wastes the send deadline.
      const held = found ? undefined : cli?.admissionProblem();
      if (held)
        return held.kind === "no_hours"
          ? {
              type: "turn.failed",
              ...at,
              error: {
                code: "freebuff_no_hours",
                kind: "usage_limit",
                message: `Freebuff has no hours for the model this was sent on. It says: ${held.line}`,
              },
            }
          : {
              type: "turn.failed",
              ...at,
              error: {
                code: "freebuff_needs_confirmation",
                kind: "fatal",
                message: `Freebuff is asking before it spends hours on the model this message goes to, and CodeDen doesn't answer spending questions on its own. It says: ${held.line} Confirm it in Freebuff, or pick a model that doesn't need the question.`,
              },
            };
      const gone = cli?.exited === true;
      let look: FreebuffLook | undefined;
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
          this.started(turn, cli ? `${CLI_CHAT}${look.chat}` : look.chat, look.folder);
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
      const waitMs = cli ? this.timings.cliSendMs : this.timings.sendMs;
      if (gone || Date.now() - since > (found ? this.timings.silenceMs : waitMs)) {
        const why = problem ? ` CodeDen couldn't read Freebuff's chats: ${problem}` : "";
        const message = found
          ? `Freebuff ${gone ? "closed before it finished" : "went quiet"}.${cli ? "" : " Look at its chat in the app."}${why}`
          : cli
            ? `Freebuff didn't take the message. It says: ${cli.lastLines()}${why}`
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

function seconds(ms: number): string {
  return `${Math.ceil(ms / 1000)} seconds`;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) =>
    process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
  return norm(a) === norm(b);
}
