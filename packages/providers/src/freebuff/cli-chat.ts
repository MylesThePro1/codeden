import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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
      if (this.dir && stamp === this.stamp) return undefined;
      const messages = JSON.parse(readFileSync(file, "utf8")) as CliMessage[];
      const sent = messages.findLastIndex(
        (m) =>
          m.variant === "user" &&
          [m, ...(m.textAttachments ?? [])].some((t) => t.content?.includes(this.task)),
      );
      if (sent < 0) continue;
      this.dir = dir;
      this.stamp = stamp;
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
      usage: null,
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
