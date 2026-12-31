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
      // The CLI's chat files carry no token usage; its log keeps each step's context size.
      usage: freebuffCliLogUsage(dir, this.since),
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
 * What the chat's log records since `since`. Two kinds of line carry tokens:
 *
 * - `Start agent … step` lines: one model call each, with `data.contextTokenCount` = the
 *   prompt's size as the tool's own usage view counts input. The log splits no cache and
 *   carries no output counts, so this is `inputTokens` and nothing else.
 * - `Compaction attempt finished` lines that carry `input`/`cached`/`output`: that call's own
 *   usage apart.
 *
 * The counts are the tool's own context sizes, not a per-call split, so the usage is flagged
 * `estimated` and the report labels it so. Null when the log is missing or silent.
 */
export function freebuffCliLogUsage(dir: string, since: number, to?: number): Usage | null {
  let text: string;
  try {
    text = readFileSync(join(dir, "log.jsonl"), "utf8");
  } catch {
    return null;
  }
  let input = 0;
  let cacheRead = 0;
  let output = 0;
  let found = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry: {
      timestamp?: unknown;
      msg?: unknown;
      data?: {
        contextTokenCount?: unknown;
        input?: unknown;
        cached?: unknown;
        output?: unknown;
      } | null;
    };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const data = entry.data;
    if (!data) continue;
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    // A log entry without a readable time is kept rather than lost.
    const old = !Number.isNaN(at) && at < since;
    const later = to !== undefined && !Number.isNaN(at) && at >= to;
    if (typeof data.contextTokenCount === "number" && data.contextTokenCount > 0) {
      // The step lines name themselves; anything else keeps the key out of the sum.
      const msg = typeof entry.msg === "string" ? entry.msg : "";
      if (!/^Start agent .+ step \d/.test(msg)) continue;
      if (old || later) continue;
      found = true;
      input += Math.round(data.contextTokenCount);
      continue;
    }
    if (entry.msg === "Compaction attempt finished") {
      const counted = counts(data);
      if (!counted) continue;
      if (old || later) continue;
      found = true;
      input += counted.input;
      cacheRead += counted.cached;
      output += counted.output;
    }
  }
  if (!found) return null;
  return {
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: cacheRead,
    estimated: true,
  };
}

/** A compaction line's own usage, or undefined when it carries none. */
function counts(data: {
  input?: unknown;
  cached?: unknown;
  output?: unknown;
}): { input: number; cached: number; output: number } | undefined {
  const input = count(data.input);
  const cached = count(data.cached);
  const output = count(data.output);
  return input + cached + output > 0 ? { input, cached, output } : undefined;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}
