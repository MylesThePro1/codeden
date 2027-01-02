import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { AgentEvent, Item, SessionOptions, Usage, UserInput } from "@codeden/contracts";
import {
  type InterruptOutcome,
  type ProviderSession,
  ProviderSessionError,
  type SessionConfigChange,
} from "../adapter";
import { AsyncQueue } from "../async-queue";
import type { AgentProcesses } from "../util/agent-process";
import { killTree, spawnArgs, spawnResolved } from "../util/exec";
import { POLITE_MS, type PtyModule, type PtyProcess, politeStop, ptyLines } from "../util/pty";
import { type DeepaiCli, deepaiEnv } from "./cli";
import { deepaiFailure } from "./errors";
import { DeepaiTranscript, deepaiSessionsRoot } from "./transcript";

/** One line of `deepai chat -p --output-format stream-json`. Other types are ignored. */
interface ToolLine {
  type: "tool_start" | "tool_end";
  id: string;
  tool: string;
  subject?: string;
  status?: string;
  exitCode?: number | null;
}
interface ResultLine {
  type: "result";
  status: string;
  threadId?: string | null;
  error?: string;
  /** The turn's total tokens, as the CLI reports them in its result line. */
  usage?: { inputTokens?: number; outputTokens?: number };
}
type Line = { type: "message_delta"; messageId: string; text: string } | ToolLine | ResultLine;
const LINE_TYPES = new Set(["message_delta", "tool_start", "tool_end", "result"]);

const STDERR_LIMIT = 4_000;

/**
 * One turn of the CLI. The CLI runs in its own terminal (`term`) when a PTY could be opened, so
 * a stop can send it a Ctrl+C the client answers by interrupting the agent behind it; otherwise
 * it runs on pipes (`child`), which a stop can only end with its process tree.
 */
interface Turn {
  id: string;
  child?: ChildProcess;
  term?: PtyProcess;
  /** Whether the CLI quit, one way or another. */
  exited: boolean;
  /** How the CLI quit, when it did; a run that stops without a result says so in its error. */
  exitCode?: number | null;
  stopped: boolean;
  ended: Promise<void>;
}

/**
 * Resume token until the chat's own id is known, which the CLI only gives with the final result.
 * A run cut off before that goes on with its folder's latest chat, which is this one: an agent
 * session has its folder to itself.
 */
const FOLDER_CHAT = "folder-latest";

/** A CodeDen chat on DeepAI Code: one `deepai chat --print` run per message, on one thread. */
export class DeepaiSession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private readonly threadId: string;
  private token: string | undefined;
  private model: string | undefined;
  private turn: Turn | undefined;
  /** How the last interrupt ended, for `interruptOutcome`. */
  private outcome: InterruptOutcome | undefined;
  /** The CLI's own chat file, for the token split its result line leaves out. */
  private readonly transcript: DeepaiTranscript;

  constructor(
    private readonly opts: SessionOptions,
    private readonly cli: DeepaiCli,
    private readonly home: string,
    private readonly processes?: AgentProcesses,
    private readonly pty?: () => PtyModule | null,
    private readonly politeMs: number = POLITE_MS,
  ) {
    this.threadId = `${opts.sessionId}:thread-root`;
    this.token = opts.resumeToken;
    this.model = opts.model;
    this.transcript = new DeepaiTranscript(deepaiSessionsRoot(home), opts.cwd);
    this.events.push({ type: "thread.started", thread: { id: this.threadId } });
    this.events.push({
      type: "session.updated",
      ...(this.token ? { resumeToken: this.token } : {}),
      ...(this.model ? { model: this.model } : {}),
    });
  }

  resumeToken(): string | undefined {
    return this.token;
  }

  async configure(change: SessionConfigChange): Promise<void> {
    if (change.model === undefined) return;
    this.model = change.model ?? undefined;
    if (this.model) this.events.push({ type: "session.updated", model: this.model });
  }

  async send(input: UserInput): Promise<void> {
    if (this.events.isClosed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.turn) throw new ProviderSessionError("turn_running", "A turn is already running");
    const turn: Turn = {
      id: randomUUID(),
      exited: false,
      stopped: false,
      ended: Promise.resolve(),
    };
    const [file, argv] = spawnArgs(this.cli.command, [...this.cli.prefix, ...this.args()]);
    const pty = this.pty?.() ?? null;
    if (pty) {
      turn.term = pty.spawn(file, argv, {
        name: "xterm-256color",
        cols: 120,
        rows: 45,
        cwd: this.opts.cwd,
        env: deepaiEnv(this.home, this.opts.env),
      });
      turn.term.onExit((event) => {
        turn.exited = true;
        turn.exitCode = event.exitCode;
      });
    } else {
      turn.child = spawnResolved(this.cli.command, [...this.cli.prefix, ...this.args()], {
        cwd: this.opts.cwd,
        env: deepaiEnv(this.home, this.opts.env),
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.processes?.watch(turn.child);
    }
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
    const confirmed = await politeStop(
      turn.term && { write: (data) => turn.term?.write(data), exited: () => turn.exited },
      () => this.kill(turn),
      this.politeMs,
    );
    this.outcome = confirmed
      ? { mayBeRunning: false }
      : {
          mayBeRunning: true,
          reason: turn.term
            ? "The client was still on after its Ctrl+C and was ended; what it ran may not have stopped."
            : "The client ran without a terminal, so it was ended without a Ctrl+C and its agent may still be running.",
        };
    await turn.ended;
  }

  interruptOutcome(): InterruptOutcome {
    return this.outcome ?? { mayBeRunning: false };
  }

  async respond(requestId: string): Promise<void> {
    throw new ProviderSessionError("unknown_request", `Unknown request ${requestId}`);
  }

  async close(): Promise<void> {
    await this.interrupt();
    this.events.close();
  }

  private args(): string[] {
    const { readOnly, planMode, autonomy } = this.opts;
    // Nobody can answer a question in print mode, so there is no "ask".
    const mode =
      readOnly || planMode ? "plan" : autonomy === "unrestricted" ? "full-access" : "auto";
    return [
      "chat",
      // The message itself goes in on stdin: a command line has a length limit.
      "--print",
      "Do what the text below asks.",
      "--output-format",
      "stream-json",
      "--mode",
      mode,
      ...(this.model ? ["--model", this.model] : []),
      ...(this.token === FOLDER_CHAT ? ["--continue"] : this.token ? ["--resume", this.token] : []),
    ];
  }

  private prompt(input: UserInput): string {
    const files = input.attachments.flatMap((a) => ("path" in a && a.path ? [a.path] : []));
    const text = [input.text, ...files.map((f) => `Attached file: ${f}`)].join("\n");
    // The CLI takes no system prompt, and a resumed thread already has it.
    if (this.token || !this.opts.systemPrompt) return text;
    return `<instructions>\n${this.opts.systemPrompt}\n\nYou run in DeepAI Code, so CodeDen's own tools named above are not available to you. Use git and gh instead.\n</instructions>\n\n${text}`;
  }

  private item(turn: Turn, type: "item.started" | "item.completed", item: Item): void {
    this.events.push({ type, threadId: this.threadId, turnId: turn.id, item });
  }

  /** Run one turn; resolves with the event that ends it. */
  private async run(turn: Turn, input: UserInput): Promise<AgentEvent> {
    const at = { threadId: this.threadId, turnId: turn.id };
    const turnStartedAt = Date.now();
    this.events.push({ type: "turn.started", ...at });
    this.item(turn, "item.completed", {
      id: randomUUID(),
      kind: "user_message",
      status: "completed",
      input,
    });
    let stderr = "";
    let result: ResultLine | undefined;
    let spawnError: string | null = null;
    const message = new MessageItems((type, item) => this.item(turn, type, item), this.delta(turn));
    if (turn.child) {
      const child = turn.child;
      const exited = new Promise<string | null>((resolve) => {
        child.once("error", (error) => resolve(error.message));
        child.once("close", (code) => {
          turn.exitCode = code;
          resolve(null);
        });
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-STDERR_LIMIT);
      });
      // A CLI that quits before reading its input reports why itself.
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(this.prompt(input));
      if (child.stdout) {
        for await (const raw of createInterface({ input: child.stdout })) {
          this.line(turn, message, raw, (line) => {
            result = line;
          });
        }
      }
      spawnError = await exited;
    } else if (turn.term) {
      // A terminal merges stderr into stdout and echoes the prompt back; unparseable lines are
      // ignored, and the echo arrives before the CLI answers.
      const lines = ptyLines(turn.term);
      // Ctrl+D after the message: the terminal has no pipe's end-of-file of its own.
      turn.term.write(`${this.prompt(input)}\n\u0004`);
      for await (const raw of lines) {
        this.line(turn, message, raw, (line) => {
          result = line;
        });
      }
    }
    message.finish();
    if (result?.threadId && result.threadId !== this.token) {
      this.token = result.threadId;
      this.events.push({ type: "session.updated", resumeToken: this.token });
    }
    const usage = this.turnUsage(turnStartedAt, result?.usage);
    if (usage) {
      this.events.push({ type: "usage.updated", ...at, usage });
    }
    if (turn.stopped) return { type: "turn.interrupted", ...at, reason: "user" };
    if (result?.status === "completed") {
      return { type: "turn.completed", ...at, stopReason: "end_turn" };
    }
    const why = result?.error || spawnError || stderr.trim() || stoppedEarly(turn.exitCode);
    return { type: "turn.failed", ...at, error: { message: why, ...deepaiFailure(why) } };
  }

  /**
   * The turn's usage to report. The CLI's result line carries only a prompt and an output
   * total, with the turn's cached reads and writes folded into the prompt figure, so the
   * per-call split comes from the CLI's own session file when it has one; otherwise the
   * reported totals stand.
   */
  private turnUsage(
    startedAt: number,
    reported: { inputTokens?: number; outputTokens?: number } | undefined,
  ): Usage | undefined {
    const split = this.transcript.usageSince(startedAt);
    if (split) return split;
    if (!reported) return undefined;
    const inputTokens = tokenCount(reported.inputTokens);
    const outputTokens = tokenCount(reported.outputTokens);
    return inputTokens + outputTokens > 0 ? { inputTokens, outputTokens } : undefined;
  }

  /** Handle one line of the CLI's output; a result line is handed on, the rest became events. */
  private line(
    turn: Turn,
    message: MessageItems,
    raw: string,
    result: (line: ResultLine) => void,
  ): void {
    const line = parse(raw);
    // Its first line, whatever it is, means the chat exists.
    if (!this.token && this.opts.role === "agent" && line?.type !== "result") {
      this.token = FOLDER_CHAT;
      this.events.push({ type: "session.updated", resumeToken: this.token });
    }
    if (!line) return;
    if (line.type === "message_delta") message.add(line.messageId, line.text);
    else {
      message.finish();
      if (line.type === "result") result(line);
      else this.tool(turn, line);
    }
  }

  /** End the turn's CLI and everything under it, a terminal's client by its terminal. */
  private kill(turn: Turn): void {
    if (turn.term) {
      try {
        turn.term.kill();
      } catch {
        // it ended in the meantime
      }
    } else if (turn.child) killTree(turn.child);
  }

  private delta(turn: Turn): (itemId: string, text: string) => void {
    return (itemId, text) =>
      this.events.push({
        type: "item.delta",
        threadId: this.threadId,
        turnId: turn.id,
        itemId,
        delta: { type: "text", text },
      });
  }

  private tool(turn: Turn, line: ToolLine): void {
    const done = line.type === "tool_end";
    const failed = done && line.status !== undefined && line.status !== "completed";
    const base = {
      id: `${turn.id}:${shortId(line.id)}`,
      kind: "tool_call" as const,
      status: done
        ? failed
          ? ("failed" as const)
          : ("completed" as const)
        : ("in_progress" as const),
      toolName: line.tool,
    };
    this.item(turn, done ? "item.completed" : "item.started", toolItem(base, line));
  }
}

/** Some models send step ids of several hundred characters; an event with an id that long is refused. */
function shortId(id: string): string {
  return id.length <= 100 ? id : createHash("sha256").update(id).digest("hex");
}

function toolItem(
  base: {
    id: string;
    kind: "tool_call";
    status: "in_progress" | "completed" | "failed";
    toolName: string;
  },
  line: ToolLine,
): Item {
  if (line.tool === "command_execution") {
    return {
      ...base,
      toolKind: "command",
      command: line.subject ?? "",
      ...(typeof line.exitCode === "number" ? { exitCode: line.exitCode } : {}),
    };
  }
  if (line.tool === "file_change") {
    return {
      ...base,
      toolKind: "file_edit",
      changes: [{ path: line.subject ?? "", change: "modify" }],
    };
  }
  return { ...base, toolKind: "other", title: line.subject || line.tool };
}

/** A CLI that quit without a result line at least says how it quit. */
function stoppedEarly(exitCode: number | null | undefined): string {
  return typeof exitCode === "number"
    ? `DeepAI Code stopped early (exit code ${exitCode})`
    : "DeepAI Code stopped early";
}

function tokenCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function parse(raw: string): Line | undefined {
  try {
    const line = JSON.parse(raw) as Partial<Line> | null;
    return line?.type && LINE_TYPES.has(line.type) ? (line as Line) : undefined;
  } catch {
    return undefined;
  }
}

/** The streamed answer: each message of the CLI becomes one item. */
class MessageItems {
  private open: { key: string; id: string; text: string } | undefined;

  constructor(
    private readonly emit: (type: "item.started" | "item.completed", item: Item) => void,
    private readonly delta: (itemId: string, text: string) => void,
  ) {}

  add(key: string, text: string): void {
    if (this.open?.key !== key) {
      this.finish();
      this.open = { key, id: randomUUID(), text: "" };
      this.emit("item.started", {
        id: this.open.id,
        kind: "assistant_message",
        status: "in_progress",
        text: "",
      });
    }
    this.open.text += text;
    this.delta(this.open.id, text);
  }

  finish(): void {
    if (!this.open) return;
    const { id, text } = this.open;
    this.open = undefined;
    this.emit("item.completed", { id, kind: "assistant_message", status: "completed", text });
  }
}
