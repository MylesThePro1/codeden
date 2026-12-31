import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Usage } from "@codeden/contracts";

/** Where the CLI's own agent stores its sessions, under the app's home. */
export function deepaiSessionsRoot(home: string): string {
  return join(home, "userdata", "deepai", "pi", "deepai", "sessions");
}

interface SessionUsage {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  reasoning?: unknown;
  cost?: { total?: unknown } | null;
}

interface SessionLine {
  type?: unknown;
  cwd?: unknown;
  message?: {
    role?: unknown;
    timestamp?: unknown;
    usage?: unknown;
  } | null;
}

/** The first bytes of a file, enough for its opening `session` line. */
const HEAD_BYTES = 4_096;
/** A session file is written just after a turn ends; scans look at files written since. */
const RECENT_MS = 60_000;

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

/** A USD figure, kept whole (never rounded to a whole number). */
const money = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * The CLI's own record of a chat, read for what its result line leaves out. A
 * `deepai chat --print` run reports only a turn's prompt and output totals, with the cached
 * reads and writes folded into the prompt figure; the session files it keeps have each model
 * call's usage apart (`input`, `cacheRead`, `cacheWrite`, `reasoning`, `cost`). Only files
 * whose opening line names the session's own working folder are read, and nothing is written.
 */
export class DeepaiTranscript {
  /** The folders whose chats belong to this session's working folder. */
  private dirs: string[] | undefined;

  constructor(
    private readonly root: string,
    private readonly cwd: string,
  ) {}

  /**
   * The per-call usage of the turn that began at `sinceMs`: the session files' assistant
   * messages written from then on, summed like the other providers report (`outputTokens`
   * holds the reasoning). A folder keeps several chats (a run that was cut off before it had
   * its id goes on with the folder's latest one, and a subagent keeps its own), so every file
   * in the folder counts. Undefined when none of them has anything for the turn, so the
   * caller can fall back to the CLI's reported totals.
   */
  usageSince(sinceMs: number): Usage | undefined {
    if (!this.dirs) this.dirs = this.find(sinceMs);
    return readDeepaiUsage(this.dirs, sinceMs);
  }

  /** The folders that name this session's working folder, among those written since. */
  private find(sinceMs: number): string[] {
    const wanted = this.cwd.toLowerCase();
    const out = new Map<string, string>();
    let dirs: string[];
    try {
      dirs = readdirSync(this.root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => join(this.root, d.name));
    } catch {
      return [];
    }
    for (const dir of dirs) {
      if (out.has(dir.toLowerCase())) continue;
      let files: string[];
      try {
        files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
      } catch {
        continue;
      }
      for (const name of files) {
        const file = join(dir, name);
        const mtime = statMtime(file);
        // A file older than the turn began was not written by it; its folder would show anyway.
        if (mtime === null || mtime < sinceMs - RECENT_MS) continue;
        if (headCwd(file)?.toLowerCase() !== wanted) continue;
        out.set(dir.toLowerCase(), dir);
        break;
      }
    }
    return [...out.values()];
  }
}

/**
 * The usage of the assistant messages the chat files under `dirs` wrote between `fromMs` and
 * `toMs` (undefined end: up to now), in the same terms as the other providers report.
 */
export function readDeepaiUsage(
  dirs: readonly string[],
  fromMs: number,
  toMs?: number,
): Usage | undefined {
  let input = 0;
  let output = 0;
  let reasoning = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let cost = 0;
  let found = false;
  for (const dir of dirs) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const name of files) {
      for (const line of lines(join(dir, name))) {
        const entry = parse(line);
        const message = entry?.message;
        const usage = message?.usage;
        if (entry?.type !== "message" || message?.role !== "assistant" || !usage) continue;
        // Messages of earlier turns are in the file too; a turn's own fall in its range.
        if (typeof message.timestamp !== "number" || message.timestamp < fromMs) continue;
        if (toMs !== undefined && message.timestamp >= toMs) continue;
        const u = usage as SessionUsage;
        found = true;
        input += count(u.input);
        output += count(u.output);
        reasoning += count(u.reasoning);
        cacheRead += count(u.cacheRead);
        cacheWrite += count(u.cacheWrite);
        cost += money((u.cost as { total?: unknown } | undefined)?.total);
      }
    }
  }
  if (!found) return undefined;
  return {
    inputTokens: input,
    // Reasoning is billed as output; CodeDen's `outputTokens` holds both.
    outputTokens: output + reasoning,
    cachedInputTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
    ...(cost > 0 ? { costUsd: Math.round(cost * 1e8) / 1e8 } : {}),
  };
}

/** When a file was last written, or null when it is gone. */
function statMtime(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** The folder a session file's opening line names, or null when it has none. */
function headCwd(file: string): string | null {
  for (const line of headLines(file, HEAD_BYTES)) {
    const entry = parse(line);
    if (entry === undefined) return null;
    return typeof entry.cwd === "string" ? entry.cwd : null;
  }
  return null;
}

/** A file's first lines, read within `limit` bytes so a scan need not load whole chats. */
function headLines(file: string, limit: number): string[] {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return [];
  }
  try {
    const head = Buffer.alloc(limit);
    const read = readSync(fd, head, 0, limit, 0);
    const text = head.subarray(0, read).toString("utf8");
    const cut = text.lastIndexOf("\n");
    return (cut >= 0 ? text.slice(0, cut) : text).trim().split("\n");
  } catch {
    return [];
  } finally {
    closeSync(fd);
  }
}

/** A file's lines. */
function lines(file: string): string[] {
  try {
    return readFileSync(file, "utf8").trim().split("\n");
  } catch {
    return [];
  }
}

function parse(line: string): SessionLine | undefined {
  try {
    const value = JSON.parse(line) as SessionLine;
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}
