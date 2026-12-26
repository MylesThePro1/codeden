import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** Session, hour, model (indexes into the scan's lists), then input, output and cache tokens. */
export type MessageUsage = [
  session: number,
  hour: number,
  model: number,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
];

/** What Claude Code's transcripts were read to: where each file ends, and each message once. */
export interface ClaudeScan {
  files: Record<string, number>;
  sessions: string[];
  models: string[];
  /** Keyed by message id: the reading with the most output, since one message repeats per line. */
  messages: Record<string, MessageUsage>;
  /** The folder name of each session's working directory. */
  folders: Record<string, string>;
}

export const emptyClaudeScan = (): ClaudeScan => ({
  files: {},
  sessions: [],
  models: [],
  messages: {},
  folders: {},
});

const CHUNK = 1 << 20;
const HOUR_MS = 3_600_000;
const OUTPUT = 4;

/** Let the server answer other requests between chunks of a long read. */
export const yieldNow = (): Promise<void> => new Promise((done) => setImmediate(done));

/**
 * The complete lines of a file from `start`, a chunk at a time. A last line still being written
 * waits for the next read: the returned offset is where the next read must start.
 */
export async function readLines(
  file: string,
  start: number,
  onLine: (line: string) => void,
): Promise<number> {
  const handle = await open(file, "r");
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = start;
    let carry: Buffer = Buffer.alloc(0);
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, CHUNK, pos + carry.length);
      if (bytesRead === 0) break;
      const data = carry.length
        ? Buffer.concat([carry, buf.subarray(0, bytesRead)])
        : buf.subarray(0, bytesRead);
      const last = data.lastIndexOf(0x0a);
      if (last < 0) {
        carry = Buffer.from(data);
        continue;
      }
      let from = 0;
      for (let nl = data.indexOf(0x0a); nl !== -1; nl = data.indexOf(0x0a, from)) {
        onLine(data.toString("utf8", from, nl));
        from = nl + 1;
      }
      pos += last + 1;
      carry = Buffer.from(data.subarray(last + 1));
      await yieldNow();
    }
    return pos;
  } finally {
    await handle.close();
  }
}

/**
 * Reads every transcript under `root` from where the last read ended. A transcript that got
 * smaller was rewritten, and what was read from it can't be trusted, so everything is read
 * again. A missing folder has no messages.
 */
export async function scanClaudeProjects(
  root: string,
  previous: ClaudeScan,
  onError: (file: string, error: unknown) => void,
  /** Called after each file that was read, with everything read so far. */
  onFile?: (scan: ClaudeScan) => void,
): Promise<ClaudeScan> {
  let names: string[];
  try {
    names = (await readdir(root, { recursive: true })).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return previous;
  }
  const sizes = new Map<string, number>();
  for (const name of names) {
    const file = join(root, name);
    try {
      sizes.set(file, (await stat(file)).size);
    } catch (error) {
      onError(file, error);
    }
  }
  const shrank = [...sizes].some(([file, size]) => size < (previous.files[file] ?? 0));
  const scan = shrank ? emptyClaudeScan() : previous;
  const sessionIx = new Map(scan.sessions.map((s, i) => [s, i]));
  const modelIx = new Map(scan.models.map((m, i) => [m, i]));
  for (const [file, size] of sizes) {
    const from = scan.files[file] ?? 0;
    if (size === from) continue;
    try {
      const end = await readLines(file, from, (line) => ingest(line, scan, sessionIx, modelIx));
      scan.files[file] = end;
      onFile?.(scan);
    } catch (error) {
      onError(file, error);
    }
  }
  return scan;
}

interface TranscriptLine {
  type?: unknown;
  sessionId?: unknown;
  timestamp?: unknown;
  cwd?: unknown;
  message?: {
    id?: unknown;
    model?: unknown;
    usage?: Record<string, unknown>;
  };
}

function ingest(
  line: string,
  scan: ClaudeScan,
  sessionIx: Map<string, number>,
  modelIx: Map<string, number>,
): void {
  if (!line.includes('"usage"')) return;
  let entry: TranscriptLine;
  try {
    entry = JSON.parse(line) as TranscriptLine;
  } catch {
    return;
  }
  const m = entry.message;
  const usage = m?.usage;
  if (
    entry.type !== "assistant" ||
    typeof m?.id !== "string" ||
    typeof m.model !== "string" ||
    m.model === "<synthetic>" ||
    !usage ||
    typeof entry.sessionId !== "string" ||
    typeof entry.timestamp !== "string"
  ) {
    return;
  }
  const at = Date.parse(entry.timestamp);
  if (Number.isNaN(at)) return;
  const output = count(usage.output_tokens);
  const seen = scan.messages[m.id];
  if (seen && seen[OUTPUT] >= output) return;
  const session = intern(scan.sessions, sessionIx, entry.sessionId);
  const model = intern(scan.models, modelIx, m.model);
  if (!scan.folders[entry.sessionId] && typeof entry.cwd === "string") {
    const folder = entry.cwd
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop();
    if (folder) scan.folders[entry.sessionId] = folder;
  }
  scan.messages[m.id] = [
    session,
    Math.floor(at / HOUR_MS),
    model,
    count(usage.input_tokens),
    output,
    count(usage.cache_read_input_tokens),
    count(usage.cache_creation_input_tokens),
  ];
}

function intern(list: string[], index: Map<string, number>, value: string): number {
  let i = index.get(value);
  if (i === undefined) {
    i = list.length;
    list.push(value);
    index.set(value, i);
  }
  return i;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
