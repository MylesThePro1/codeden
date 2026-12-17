import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, type Item, mcpTruncationNotice } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { artifacts, items } from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { ArtifactService } from "../src/services/artifacts";
import { McpOutputs } from "../src/services/sessions/mcp-outputs";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSessionEvent } from "./helpers";
import { removeTree } from "./support/remove-tree";

interface Env {
  dir: string;
  db: Database;
  store: EventStore;
  outputs: McpOutputs;
  artifactsDir: string;
  /** The session's MCP output folder (`<artifacts>/s1/mcp-output`), where the host writes. */
  outputDir: string;
}

const envs: Env[] = [];

function setup(): Env {
  const dir = mkdtempSync(join(tmpdir(), "codeden-mcp-outputs-"));
  const db = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(db.db);
  const repo = new SessionRepo(db.db, store);
  const artifactsDir = join(dir, "artifacts");
  const service = new ArtifactService(db.db, store, artifactsDir);
  const outputs = new McpOutputs({ db: db.db, store, repo, artifacts: service });
  const env = {
    dir,
    db,
    store,
    outputs,
    artifactsDir,
    outputDir: join(artifactsDir, "s1", "mcp-output"),
  };
  envs.push(env);
  return env;
}

afterEach(() => {
  for (const env of envs.splice(0)) {
    env.outputs.stop();
    env.db.close();
    removeTree(env.dir);
  }
});

/** Write a full output the way the lazy host does: the file plus its manifest line. */
function hostWrite(env: Env, name: string, content: string): string {
  mkdirSync(env.outputDir, { recursive: true });
  const path = join(env.outputDir, name);
  writeFileSync(path, content);
  const sha256 = createHash("sha256").update(content).digest("hex");
  writeFileSync(
    join(env.outputDir, "manifest.jsonl"),
    `${JSON.stringify({ file: name, sha256 })}\n`,
    { flag: "a" },
  );
  return path;
}

/** A completed MCP tool call whose output the lazy host truncated, naming `path`. */
function truncatedCall(path: string): Item {
  const notice = mcpTruncationNotice({ budgetChars: 32_000, fullChars: 100_000, path });
  return {
    id: "i-big",
    kind: "tool_call",
    toolName: "mcp__fixture__big",
    toolKind: "mcp",
    server: "fixture",
    tool: "big",
    status: "completed",
    output: { text: `${notice}\n\n${"b".repeat(100)}`, truncated: true, totalBytes: 100_000 },
  };
}

function appendCall(store: EventStore, item: Item): void {
  store.append([
    ...sampleSessionEvent(),
    agentEventToNewEvent("s1", {
      type: "item.completed",
      threadId: "t1",
      turnId: "u1",
      item,
    }),
  ]);
}

function noticeData(env: Env): { code?: string; message?: string; data?: { artifactId?: string } } {
  const notices = env.db.db.select().from(items).where(eq(items.id, "i-big-mcp-output")).all();
  expect(notices).toHaveLength(1);
  return notices[0]?.data as { code?: string; message?: string; data?: { artifactId?: string } };
}

describe("truncated MCP outputs (#92)", () => {
  it("stores a manifest-vouched full output as an artifact and links it from the turn", async () => {
    const env = setup();
    const full = hostWrite(env, "fixture-big.txt", "b".repeat(100_000));
    await env.outputs.start();
    appendCall(env.store, truncatedCall(full));
    await env.outputs.idle();

    const rows = env.db.db.select().from(artifacts).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "tool_output",
      sessionId: "s1",
      name: "fixture-big.txt",
    });
    const stored = join(env.artifactsDir, rows[0]?.path ?? "");
    expect(readFileSync(stored, "utf8")).toBe("b".repeat(100_000));

    const data = noticeData(env);
    expect(data.code).toBe("shared_artifact");
    expect(data.data?.artifactId).toBe(rows[0]?.id);
  });

  it("refuses a notice naming a file outside the session's output folder (forged)", async () => {
    const env = setup();
    // A server-controlled tool result claims a truncation pointing at some other file the
    // server can read: it must not become an artifact, manifest or no manifest.
    const secret = join(env.dir, "secret.txt");
    writeFileSync(secret, "the server must never see this stored");
    await env.outputs.start();
    appendCall(env.store, truncatedCall(secret));
    await env.outputs.idle();

    expect(env.db.db.select().from(artifacts).all()).toHaveLength(0);
    expect(noticeData(env).code).toBe("mcp_output_unavailable");
  });

  it("refuses a file whose bytes no longer match the host's manifest (swapped)", async () => {
    const env = setup();
    const full = hostWrite(env, "fixture-big.txt", "the vouched content");
    writeFileSync(full, "swapped after the host wrote it");
    await env.outputs.start();
    appendCall(env.store, truncatedCall(full));
    await env.outputs.idle();

    expect(env.db.db.select().from(artifacts).all()).toHaveLength(0);
    expect(noticeData(env).code).toBe("mcp_output_unavailable");
  });

  it("warns in the turn when the named file cannot be stored", async () => {
    const env = setup();
    await env.outputs.start();
    appendCall(env.store, truncatedCall(join(env.outputDir, "gone.txt")));
    await env.outputs.idle();

    expect(env.db.db.select().from(artifacts).all()).toHaveLength(0);
    const data = noticeData(env);
    expect(data.code).toBe("mcp_output_unavailable");
    expect(data.message).toContain("fixture");
  });

  it("links outputs stored while the server was away, on start", async () => {
    const env = setup();
    const full = hostWrite(env, "fixture-big.txt", "recovered output");
    appendCall(env.store, truncatedCall(full));
    await env.outputs.start();
    await env.outputs.idle();

    const rows = env.db.db.select().from(artifacts).all();
    expect(rows).toHaveLength(1);
    expect(readFileSync(join(env.artifactsDir, rows[0]?.path ?? ""), "utf8")).toBe(
      "recovered output",
    );
  });
});
