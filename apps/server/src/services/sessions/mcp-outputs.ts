import { readFile, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import {
  type AgentEventOf,
  agentEventToNewEvent,
  type Item,
  mcpTruncatedOutputPath,
  type RawEventEnvelope,
} from "@codeden/contracts";
import { platformPath } from "@codeden/providers";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { items } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { type ArtifactService, MAX_ATTACHMENT_BYTES, sharedArtifactNotice } from "../artifacts";
import { errorMessage } from "../errors";
import { isRemoteRunner, type RunnerDeps, type RunnerPort, runnerForSession } from "../runner-port";
import { RunnerWorkspaceFs } from "../workspace-fs/runner";
import type { SessionRepo } from "./repo";

type Completed = AgentEventOf<"item.completed">;

/** What a truncation notice says before the file it names (`mcpTruncationNotice`). */
const NOTICE_PREFIX = "Full output:";

/**
 * Full outputs of over-budget MCP tool calls (#92): CodeDen's lazy MCP host truncates a result
 * before it enters context and saves the rest to a file the result's notice names. When the
 * finished tool call lands in the transcript, that file is stored as a `tool_output` artifact
 * and shown in the turn, once per call, the way generated images are. A file that can't be
 * stored gets a warning notice instead. Stores already made are found again on start.
 */
export class McpOutputs {
  private unsubscribe: (() => void) | undefined;
  /** Notices being posted, so a repeated `item.completed` never stores an output twice. */
  private readonly posting = new Set<string>();
  /** Posts still running, for `idle`. */
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly deps: McpOutputsDeps) {}

  start(): Promise<void> {
    this.unsubscribe ??= this.deps.store.subscribe((events) => this.onEvents(events));
    return this.track(this.recover());
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Resolves once every post started so far has finished (tests). */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type !== "agent.item.completed" || !e.sessionId) continue;
      const event = e.payload as Completed;
      if (!hasTruncatedOutput(event.item)) continue;
      const sessionId = e.sessionId;
      // After the current append: posting appends events of its own.
      this.track(Promise.resolve().then(() => this.post(sessionId, event)));
    }
  }

  /** Finished calls whose truncated output was never linked, from while the server was away. */
  private async recover(): Promise<void> {
    const rows = this.deps.db
      .select({
        sessionId: items.sessionId,
        threadId: items.threadId,
        turnId: items.turnId,
        item: items.data,
      })
      .from(items)
      .where(
        and(
          eq(items.kind, "tool_call"),
          eq(items.status, "completed"),
          sql`json_extract(${items.data}, '$.output.text') like ${`%${NOTICE_PREFIX}%`}`,
        ),
      )
      .all();
    for (const row of rows) {
      const { sessionId, ...event } = row;
      await this.post(sessionId, { type: "item.completed", ...event });
    }
  }

  /**
   * Store the full output a truncated MCP result named and show it in its turn, once per call.
   * Never throws.
   */
  async post(sessionId: string, event: Completed): Promise<void> {
    if (!hasTruncatedOutput(event.item)) return;
    const item = event.item;
    const path = mcpTruncatedOutputPath(item.output?.text ?? "");
    if (!path) return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return;
    const noticeId = `${item.id}-mcp-output`;
    const key = `${sessionId}\n${noticeId}`;
    if (this.posting.has(key) || this.posted(sessionId, noticeId)) return;
    this.posting.add(key);
    try {
      const bytes = await readOutput(path, this.remoteRunner(sessionId));
      const artifact = this.deps.artifacts.save({
        bytes,
        name: basename(path),
        mediaType: "text/plain",
        kind: "tool_output",
        projectId: session.projectId,
        sessionId,
      });
      const caption =
        `Full output of ${item.server}/${item.tool} (${bytes.length} bytes, ` +
        `truncated in the agent's context)`;
      this.append(sessionId, event, sharedArtifactNotice(artifact, caption, noticeId));
    } catch (error) {
      this.deps.log?.(`truncated MCP output ${path}: ${errorMessage(error)}`);
      this.append(sessionId, event, unavailableNotice(noticeId, item, path, error));
    } finally {
      this.posting.delete(key);
    }
  }

  /**
   * The session's runner when it isn't the home runner: its outputs are on its own disk and are
   * read through it, never from this disk at a path it reported (`docs/remote-runners.md` §10).
   */
  private remoteRunner(sessionId: string): RunnerPort | undefined {
    const { runner, runners } = this.deps;
    if (!runner) return undefined;
    const port = runnerForSession({ runner, runners }, sessionId);
    return isRemoteRunner(port) ? port : undefined;
  }

  private append(sessionId: string, event: Completed, item: Item): void {
    try {
      this.deps.store.append([
        agentEventToNewEvent(sessionId, {
          type: "item.completed",
          threadId: event.threadId,
          turnId: event.turnId,
          item,
        }),
      ]);
    } catch (error) {
      this.deps.log?.(`MCP output notice ${item.id}: ${errorMessage(error)}`);
    }
  }

  private posted(sessionId: string, itemId: string): boolean {
    const row = this.deps.db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.id, itemId)))
      .get();
    return row !== undefined;
  }

  private track(work: Promise<void>): Promise<void> {
    const done = work.catch((error: unknown) => {
      this.deps.log?.(`MCP outputs: ${errorMessage(error)}`);
    });
    this.running.add(done);
    void done.finally(() => this.running.delete(done));
    return done;
  }
}

export interface McpOutputsDeps extends Partial<RunnerDeps> {
  db: Db;
  store: EventStore;
  repo: SessionRepo;
  artifacts: ArtifactService;
  log?: (message: string) => void;
}

type TruncatedMcpCall = Extract<Item, { kind: "tool_call"; toolKind: "mcp" }>;

/** A finished MCP call whose output carries the lazy host's truncation notice. */
function hasTruncatedOutput(item: Item): item is TruncatedMcpCall {
  return (
    item.kind === "tool_call" &&
    item.toolKind === "mcp" &&
    item.status === "completed" &&
    !!item.output?.text &&
    !!mcpTruncatedOutputPath(item.output.text)
  );
}

/** Shown in place of an output that could not be stored, so the user knows where it went. */
function unavailableNotice(id: string, item: TruncatedMcpCall, path: string, error: unknown): Item {
  return {
    id,
    kind: "notice",
    status: "completed",
    level: "warning",
    code: "mcp_output_unavailable",
    message:
      `Couldn't save the full output of ${item.server}/${item.tool} ` +
      `(${basename(path)}): ${errorMessage(error)}`,
  };
}

/**
 * Read a truncated output file: an absolute path to a file of at most 20 MB. Anything else is
 * refused, so no other file becomes an artifact. On a runner that doesn't share this disk
 * (`remote`), the path is the runner's and is read through it, in its folder (its own guards
 * apply).
 */
async function readOutput(path: string, remote: RunnerPort | undefined): Promise<Buffer> {
  if (remote) {
    const platform = platformPath(remote.remote?.().platform);
    if (!platform.isAbsolute(path)) throw new Error("not an absolute path");
    const files = new RunnerWorkspaceFs(remote, platform.dirname(path));
    const { bytes } = await files
      .readFile(platform.basename(path), MAX_ATTACHMENT_BYTES)
      .catch((error: unknown) => {
        const code = (error as { code?: string }).code;
        if (code === "not_found" || code === "cwd_missing") {
          throw new Error("the file no longer exists");
        }
        throw code === "too_large" ? new Error("larger than 20 MB") : error;
      });
    return bytes;
  }
  if (!isAbsolute(path)) throw new Error("not an absolute path");
  const info = await stat(path).catch((error: unknown) => {
    const missing = (error as { code?: string }).code === "ENOENT";
    throw missing ? new Error("the file no longer exists") : error;
  });
  if (!info.isFile()) throw new Error("not a file");
  if (info.size > MAX_ATTACHMENT_BYTES) throw new Error("larger than 20 MB");
  return readFile(path);
}
