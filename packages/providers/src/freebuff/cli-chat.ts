import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Usage } from "@codeden/contracts";
import { type FreebuffPart, FreebuffSteps } from "./steps";
import type { FreebuffLook } from "./transcript";

interface CliMessage {
  variant?: string;
  content?: string;
  /** A long message is filed here instead, leaving `content` empty. */
  textAttachments?: { content?: string }[];
  blocks?: CliBlock[];
  isComplete?: boolean;
}

interface CliBlock {
  type?: string;
  textType?: string;
  content?: unknown;
  toolCallId?: string;
  toolName?: unknown;
  input?: Record<string, unknown>;
  output?: unknown;
}

/**
 * Reads the chat Freebuff's CLI keeps for a message, found by the task number in it. Each chat is
 * a folder with a JSON file the CLI rewrites as it works; nothing here writes to it.
 */
export class FreebuffCliChat {
  private dir: string | undefined;
  private stamp = "";
  private logStamp = "";
  private readonly steps: FreebuffSteps;

  constructor(
    private readonly root: string,
    private readonly task: string,
    private readonly cwd: string,
    private readonly since: number,
  ) {
    this.steps = new FreebuffSteps(cwd);
  }

  /** What is new since the last look; undefined when nothing changed or it isn't there yet. */
  look(): FreebuffLook | undefined {
    for (const dir of this.dir ? [this.dir] : this.recentChats()) {
      const file = join(dir, "chat-messages.json");
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat || stat.mtimeMs < this.since) continue;
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const log = chatLogStamp(dir);
      if (this.dir && stamp === this.stamp && log === this.logStamp) return undefined;
      const messages = JSON.parse(readFileSync(file, "utf8")) as CliMessage[];
      const sent = messages.findLastIndex(
        (m) =>
          m.variant === "user" &&
          [m, ...(m.textAttachments ?? [])].some((t) => t.content?.includes(this.task)),
      );
      if (sent < 0) continue;
      this.dir = dir;
      this.stamp = stamp;
      this.logStamp = log;
      return this.read(dir, messages.slice(sent + 1));
    }
    return undefined;
  }

  private read(dir: string, after: CliMessage[]): FreebuffLook {
    const answers = after.filter((m) => m.variant === "ai");
    const over = answers.at(-1)?.isComplete === true;
    return {
      chat: dir.split(/[\\/]/).at(-1) ?? dir,
      folder: this.cwd,
      steps: this.steps.take(
        answers.map((m, i) => ({ key: String(i), parts: (m.blocks ?? []).map(partOf) })),
        over,
      ),
      ended: over ? "completed" : null,
      // The CLI's chat files carry no token usage; its log keeps each model call's context
      // size, which is what the tool's own usage view counts as input. It splits no cache.
      usage: chatLogUsage(dir, this.since),
    };
  }

  private recentChats(): string[] {
    // Every chat of every project: a chat's folder mtime says nothing about its file (the CLI
    // writes in place and can keep writing into a folder it created turns ago), so only the
    // chat-messages.json mtime inside look() decides what is new enough to read.
    return folders(this.root).flatMap((project) => folders(join(project, "chats")));
  }
}

function partOf(block: CliBlock): FreebuffPart {
  if (block.type === "text")
    return { kind: block.textType === "reasoning" ? "reasoning" : "text", text: block.content };
  return {
    kind: block.type,
    id: block.toolCallId,
    toolName: block.toolName,
    input: block.input,
    output: block.output,
    ...(block.output === undefined ? {} : { status: "success" }),
  };
}

function folders(dir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
}

/** When the chat's log was last written, as a stamp; empty when there is none. */
function chatLogStamp(dir: string): string {
  const stat = statSync(join(dir, "log.jsonl"), { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}` : "";
}

/**
 * The prompt traffic the chat's log records since `since`: one model call's context size per
 * log entry, as the tool's own usage view counts input. The log splits no cache and carries
 * no output counts, so only `inputTokens` is known. Null when the log is missing or silent.
 */
function chatLogUsage(dir: string, since: number): Usage | null {
  let text: string;
  try {
    text = readFileSync(join(dir, "log.jsonl"), "utf8");
  } catch {
    return null;
  }
  let context = 0;
  let found = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry: { timestamp?: unknown; data?: { contextTokenCount?: unknown } | null };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const counted = entry.data?.contextTokenCount;
    if (typeof counted !== "number" || !Number.isFinite(counted) || counted <= 0) continue;
    const ts = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    // A log entry without a readable time is kept rather than lost.
    if (!Number.isNaN(ts) && ts < since) continue;
    found = true;
    context += Math.round(counted);
  }
  return found ? { inputTokens: context } : null;
}
