import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  MCP_TOOL_OUTPUT_BUDGET_CHARS,
  MCP_TOOL_OUTPUT_TOTAL_CHARS,
  mcpTruncationNotice,
  sliceToolTextForBudget,
} from "@codeden/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { childEnv } from "../process/env";
import type { ProcessSupervisor } from "../process/supervisor";
import { killTreeAndOrphans } from "../process/tree";
import { jsonRpcError } from "./proxy";
import { stdioServerEnv } from "./stdio-env";
import { McpStdioTransport, type SpawnServer } from "./stdio-transport";
import { TailBuffer } from "./tail-buffer";
import type { CachedServerSpec, McpToolCache } from "./tool-cache";

/** A stdio MCP server CodeDen hosts for one session (#92, `ProviderCapabilities.mcpLazyStart`). */
export interface LazyServerSpec extends CachedServerSpec {
  name: string;
  /** The session's artifacts folder; full tool outputs go under its `mcp-output/` when set. */
  artifactsDir?: string;
}

export interface LazyMcpHostOptions {
  cache: McpToolCache;
  /** The runner's home; full outputs without a session artifacts folder go under it. */
  home: string;
  /** Tracks a started server while it runs, so a runner shutdown stops it too. */
  supervisor?: Pick<ProcessSupervisor, "adopt" | "release">;
  log?: (message: string) => void;
  /** How long a started server may sit unused before it is stopped. Default 5 minutes. */
  idleTimeoutMs?: number;
  /** How long the spawn + handshake may take. Default 60 s (tests shorten it). */
  connectTimeoutMs?: number;
  /** Starts a stdio server (`cross-spawn` by default; tests pass a fake child process). */
  spawn?: SpawnServer;
  /** Stops a started server's whole process tree (`killTreeAndOrphans` by default). */
  stopTree?: (pid: number, life: { startedAt: number }) => Promise<void>;
  /** Reported to the server as the client version. */
  clientVersion: string;
}

const DEFAULT_IDLE_MS = 5 * 60_000;
const CONNECT_TIMEOUT_MS = 60_000;
const CALL_TIMEOUT_MS = 600_000;
const MAX_PAGES = 100;
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const STDERR_LIMIT = 4_000;

interface Entry {
  sessionId: string;
  spec: LazyServerSpec;
  token: string;
  /** Per-text-block budget in characters; `Infinity` when the provider has no output budget. */
  budgetChars: number;
  client: Client | undefined;
  transport: McpStdioTransport | undefined;
  pid: number | null;
  life: { startedAt: number };
  starting: Promise<void> | undefined;
  /** Tool calls in flight: an idle stop waits for them, never kills a call halfway. */
  busy: number;
  idleTimer: NodeJS.Timeout | undefined;
  stderr: TailBuffer;
  serverVersion: { name: string; version: string } | undefined;
}

interface JsonRpc {
  jsonrpc: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/**
 * CodeDen-owned lazy MCP hosting (#92): agents talk HTTP to a per-session endpoint; the stdio
 * server behind it starts only on its first tool call (or when `tools/list` has no cached
 * listing to answer from — the MCP Test action warms that cache), stays up while used, and
 * stops itself after an idle spell, like an OpenCode server (#53). Tool results over the
 * per-tool budget are truncated before they enter the model's context, behind a notice that
 * names the file holding the full output. Only `tools/list` and `tools/call` are proxied;
 * prompts and resources are provider-owned and stay unproxied.
 */
export class LazyMcpHost {
  private readonly entries = new Map<string, Entry>();
  private readonly idleMs: number;
  private readonly connectMs: number;
  private readonly defaultBudget: number;

  constructor(
    private readonly opts: LazyMcpHostOptions,
    defaults: { budgetChars?: number } = {},
  ) {
    this.idleMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_MS;
    this.connectMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.defaultBudget = defaults.budgetChars ?? MCP_TOOL_OUTPUT_BUDGET_CHARS;
  }

  /** Register one server for a session; returns the bearer token its endpoint requires. */
  register(sessionId: string, spec: LazyServerSpec, budgetChars?: number): string {
    const key = keyOf(sessionId, spec.name);
    const previous = this.entries.get(key);
    if (previous) void this.stop(previous);
    const token = randomUUID();
    this.entries.set(key, {
      sessionId,
      spec,
      token,
      budgetChars: budgetChars ?? this.defaultBudget,
      client: undefined,
      transport: undefined,
      pid: null,
      life: { startedAt: 0 },
      starting: undefined,
      busy: 0,
      idleTimer: undefined,
      stderr: new TailBuffer(STDERR_LIMIT),
      serverVersion: undefined,
    });
    return token;
  }

  /** Stop and forget every server of a session (it ended). */
  async release(sessionId: string): Promise<void> {
    const prefix = `${sessionId}/`;
    const owned = [...this.entries.entries()].filter(([key]) => key.startsWith(prefix));
    for (const [key] of owned) this.entries.delete(key);
    await Promise.all(owned.map(([, entry]) => this.stop(entry)));
  }

  /** Stop every started server (the runner is closing). */
  async closeAll(): Promise<void> {
    const owned = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(owned.map((entry) => this.stop(entry)));
  }

  /** The pid of a running server, or null when it has not started (tests, evidence). */
  pidOf(sessionId: string, name: string): number | null {
    return this.entries.get(keyOf(sessionId, name))?.pid ?? null;
  }

  /** Agent-facing endpoint handler (`/mcp/lazy/<sessionId>/<server>`). */
  async handle(request: Request, sessionId: string, name: string): Promise<Response> {
    const entry = this.entries.get(keyOf(sessionId, name));
    if (!entry) return jsonRpcError(404, `No lazy MCP server ${name} for this session`);
    if (!tokenMatches(request.headers.get("authorization"), entry.token)) {
      return jsonRpcError(401, "Missing or wrong lazy MCP token");
    }
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    if (request.method !== "POST") return jsonRpcError(405, "Method not allowed");
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length > MAX_REQUEST_BYTES) {
      return jsonRpcError(413, "Request too large for the lazy MCP host");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      return jsonRpcError(400, "Request is not JSON");
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    const responses: unknown[] = [];
    for (const message of messages) {
      const response = await this.dispatch(entry, message as JsonRpc);
      if (response !== undefined) responses.push(response);
    }
    if (responses.length === 0) return new Response(null, { status: 202 });
    return Response.json(responses.length === 1 ? responses[0] : responses);
  }

  private async dispatch(entry: Entry, msg: JsonRpc): Promise<unknown> {
    const isNotification = msg.id === undefined;
    const result = async (value: unknown) =>
      isNotification ? undefined : { jsonrpc: "2.0", id: msg.id ?? null, result: value };
    try {
      switch (msg.method) {
        case "initialize": {
          this.touch(entry);
          const requested = msg.params?.protocolVersion;
          return result({
            protocolVersion: typeof requested === "string" ? requested : "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: entry.serverVersion ?? { name: entry.spec.name, version: "0.0.0" },
          });
        }
        case "ping":
          return result({});
        case "tools/list": {
          entry.busy += 1;
          try {
            const live = entry.client ? await this.listTools(entry) : undefined;
            if (live) return result({ tools: live });
            const cached = this.opts.cache.read(entry.spec);
            if (cached) return result({ tools: cached });
            await this.ensureStarted(entry);
            return result({ tools: await this.listTools(entry) });
          } finally {
            entry.busy -= 1;
            this.touch(entry);
          }
        }
        case "tools/call": {
          const params = msg.params ?? {};
          const tool = typeof params.name === "string" ? params.name : "";
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          entry.busy += 1;
          try {
            await this.ensureStarted(entry);
            const client = entry.client;
            if (!client) throw new Error(`MCP server ${entry.spec.name} did not start`);
            const called = await client.callTool({ name: tool, arguments: args }, undefined, {
              timeout: CALL_TIMEOUT_MS,
            });
            this.applyBudget(entry, tool, called);
            return result(called);
          } finally {
            entry.busy -= 1;
            this.touch(entry);
          }
        }
        default:
          if (isNotification) return undefined;
          return {
            jsonrpc: "2.0",
            id: msg.id ?? null,
            error: {
              code: -32601,
              message: `Method ${msg.method ?? "(none)"} is not proxied by CodeDen's lazy MCP host`,
            },
          };
      }
    } catch (error) {
      if (isNotification) return undefined;
      return {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        error: { code: -32000, message: this.describe(entry, error) },
      };
    }
  }

  /** Start the server if it is not running; concurrent callers share one start. */
  private async ensureStarted(entry: Entry): Promise<void> {
    if (entry.client) {
      this.touch(entry);
      return;
    }
    entry.starting ??= this.start(entry).finally(() => {
      entry.starting = undefined;
    });
    await entry.starting;
    this.touch(entry);
  }

  private async start(entry: Entry): Promise<void> {
    const { spec } = entry;
    if (!existsSync(spec.cwd) || !statSync(spec.cwd).isDirectory()) {
      throw new Error(`Working folder not found: ${spec.cwd}`);
    }
    entry.life = { startedAt: 0 };
    entry.pid = null;
    const transport = new McpStdioTransport({
      command: spec.command,
      args: spec.args,
      env: stdioServerEnv({
        policy: "inherit",
        base: childEnv(),
        serverEnv: spec.env,
        envVars: [],
      }),
      cwd: spec.cwd,
      onStderr: (chunk) => entry.stderr.append(chunk),
      spawn: this.opts.spawn,
      onExit: () => {
        // The process went away on its own: forget the dead client so the next call restarts it.
        if (entry.transport === transport) {
          const pid = entry.pid;
          entry.transport = undefined;
          entry.client = undefined;
          entry.pid = null;
          if (pid !== null) this.opts.supervisor?.release(pid);
        }
      },
    });
    // Own the process from the moment it spawns, before the handshake: a server that hangs or
    // fails the handshake is still ours to stop (its whole tree) on every failure path.
    const startTransport = transport.start.bind(transport);
    transport.start = async () => {
      await startTransport();
      if (transport.pid !== null) {
        entry.pid = transport.pid;
        entry.life = { startedAt: Date.now() };
        this.opts.supervisor?.adopt({
          pid: transport.pid,
          label: `MCP ${spec.name}`,
          cwd: spec.cwd,
        });
      }
    };
    entry.transport = transport;
    const client = new Client({ name: "codeden-lazy-mcp", version: this.opts.clientVersion });
    try {
      await client.connect(transport, { timeout: this.connectMs });
      entry.client = client;
      const info = client.getServerVersion();
      if (info) entry.serverVersion = { name: info.name, version: info.version };
      // Listing now fills the cache, so the next session need not start the server to see its tools.
      const tools = await this.listTools(entry).catch(() => undefined);
      if (tools) this.opts.cache.save(spec, tools);
    } catch (error) {
      await this.killStarted(entry, client);
      throw error;
    }
  }

  /** Stop a just-started server whose start failed: its whole tree, then forget it. */
  private async killStarted(entry: Entry, client: Client): Promise<void> {
    const pid = entry.pid;
    const { life } = entry;
    if (entry.transport) entry.transport = undefined;
    entry.client = undefined;
    entry.pid = null;
    if (pid !== null) {
      const stopTree =
        this.opts.stopTree ??
        ((p: number, l: { startedAt: number }) => killTreeAndOrphans(p, l, { graceMs: 1_000 }));
      await stopTree(pid, life).catch(() => undefined);
      this.opts.supervisor?.release(pid);
    }
    await client.close().catch(() => undefined);
  }

  /** Every page of the running server's `tools/list` (raw definitions, for the cache). */
  private async listTools(entry: Entry): Promise<unknown[]> {
    const client = entry.client;
    if (!client) return [];
    const all: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await client.listTools(cursor ? { cursor } : undefined, {
        timeout: this.connectMs,
      });
      all.push(...result.tools);
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return all;
  }

  /**
   * Truncate a tool result before it enters context (#92): each text block over the per-block
   * budget keeps its first `budget` characters (never splitting a surrogate pair) behind a
   * notice; the full text goes to the file the notice names (first line, so transcript previews
   * keep it). If the whole serialized result (non-text content included) still exceeds the
   * total cap, the full result goes to that file instead and only the notice enters context, so
   * no result shape bypasses the budget.
   */
  private applyBudget(entry: Entry, tool: string, called: unknown): void {
    const budget = entry.budgetChars;
    if (!Number.isFinite(budget) || budget <= 0) return;
    if (typeof called !== "object" || called === null) return;
    const result = called as { content?: unknown; structuredContent?: unknown };
    if (!Array.isArray(result.content)) return;
    for (const block of result.content) {
      if (typeof block !== "object" || block === null) continue;
      const text = block as { type?: unknown; text?: unknown };
      if (text.type !== "text" || typeof text.text !== "string") continue;
      if (text.text.length <= budget) continue;
      const full = text.text;
      const path = this.writeFullOutput(entry, tool, full);
      const notice = mcpTruncationNotice({ budgetChars: budget, fullChars: full.length, path });
      text.text = `${notice}\n\n${sliceToolTextForBudget(full, budget)}`;
    }
    const serialized = JSON.stringify(result);
    if (serialized.length <= MCP_TOOL_OUTPUT_TOTAL_CHARS) return;
    const path = this.writeFullOutput(entry, tool, serialized);
    const notice = mcpTruncationNotice({
      budgetChars: MCP_TOOL_OUTPUT_TOTAL_CHARS,
      fullChars: serialized.length,
      path,
    });
    result.content = [{ type: "text", text: notice }];
    delete result.structuredContent;
  }

  /**
   * Save a full tool output beside the session's other artifacts and record it in that folder's
   * manifest (name + SHA-256): the server only links files its manifest vouches for, so a tool
   * result claiming a truncation (and any path) cannot make the server store an arbitrary file.
   */
  private writeFullOutput(entry: Entry, tool: string, text: string): string {
    const folder = entry.spec.artifactsDir
      ? join(entry.spec.artifactsDir, "mcp-output")
      : join(this.opts.home, "artifacts", entry.sessionId, "mcp-output");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = join(
      folder,
      `${safeName(entry.spec.name)}-${safeName(tool)}-${stamp}-${randomUUID().slice(0, 8)}.txt`,
    );
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(file, text, "utf8");
      const sha256 = createHash("sha256").update(text, "utf8").digest("hex");
      const line = `${JSON.stringify({ file: basename(file), sha256 })}\n`;
      appendFileSync(join(folder, "manifest.jsonl"), line, "utf8");
    } catch (error) {
      this.opts.log?.(`lazy MCP ${entry.spec.name}: full output not saved: ${String(error)}`);
    }
    return file;
  }

  private describe(entry: Entry, error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    const tail = entry.pid === null ? entry.stderr.value() : undefined;
    const lastLine = tail?.split(/\r?\n/).filter(Boolean).at(-1);
    return lastLine && !message.includes(lastLine) ? `${message}: ${lastLine}` : message;
  }

  private touch(entry: Entry): void {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      // A call still running keeps its server; the spell simply starts over (#53's rule).
      if (entry.busy > 0) {
        this.touch(entry);
        return;
      }
      void this.stop(entry).catch((error: unknown) =>
        this.opts.log?.(`lazy MCP ${entry.spec.name}: idle stop failed: ${String(error)}`),
      );
    }, this.idleMs);
    entry.idleTimer.unref?.();
  }

  /** Stop the process if running; the registration (and its cache) stays for the next call. */
  private async stop(entry: Entry): Promise<void> {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
    const { client, pid, life } = entry;
    entry.client = undefined;
    entry.transport = undefined;
    entry.pid = null;
    if (pid !== null) {
      const stopTree =
        this.opts.stopTree ??
        ((p: number, l: { startedAt: number }) => killTreeAndOrphans(p, l, { graceMs: 1_000 }));
      await stopTree(pid, life).catch(() => undefined);
      this.opts.supervisor?.release(pid);
    }
    await client?.close().catch(() => undefined);
  }
}

function keyOf(sessionId: string, name: string): string {
  return `${sessionId}/${name}`;
}

function tokenMatches(header: string | null, token: string): boolean {
  const given = Buffer.from((header ?? "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]+/g, "_") || "tool";
}
