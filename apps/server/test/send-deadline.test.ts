import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  CODEDEN_VERSION,
  encodeLinkFrame,
  LinkFrameDecoder,
  RUNNER_PROTOCOL_VERSION,
  type RunnerCommandOf,
  type RunnerWelcome,
  type ServerToRunnerMessage,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { RunnerClient, type RunnerStepProgress } from "../src/runner/client";
import type { LinkProcess } from "../src/runner/transport-exec";
import { removeTree } from "./support/remove-tree";

/**
 * A command's deadline covers its step, not the wait before it (#280): the runner reports the
 * step beginning (`progress`) once it is dequeued, and the server re-arms the deadline from
 * that report. A command that never dequeues times out on the wait allowance, naming it.
 */

const RUNNER_ID = "r-send-deadline";

interface ScriptedLink {
  /** Write these runner messages; resolves once the client has read them. */
  write: (messages: unknown[]) => Promise<void>;
  /** Commands the client sent, in order. */
  commands: Array<{ id: string; name: string }>;
}

let dir: string;
let database: Database;
let store: EventStore;
let client: RunnerClient | undefined;
let links: ScriptedLink[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-send-deadline-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  links = [];
});

afterEach(async () => {
  vi.useRealTimers();
  await client?.stop();
  client = undefined;
  database.close();
  await removeTree(dir);
});

function welcome(): RunnerWelcome {
  return {
    type: "welcome",
    protocolVersion: RUNNER_PROTOCOL_VERSION,
    runnerId: RUNNER_ID,
    runnerVersion: CODEDEN_VERSION,
    pid: process.pid,
    startedAt: "2026-12-19T10:00:00.000Z",
    capabilities: { pty: true, browser: true, git: true, mcpProxy: false },
    providers: [],
    sessions: [],
    journal: { lastSeq: 0, unacked: 0 },
    draining: false,
  };
}

/** A link that welcomes the client and records the commands it sends; nothing else answers. */
function scriptedLink(): LinkProcess {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const decoder = new LinkFrameDecoder();
  const exitListeners: Array<(code: number | null) => void> = [];
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    for (const listener of exitListeners.splice(0)) listener(0);
  };
  const link: ScriptedLink = {
    commands: [],
    write: async (messages) => {
      const read = once(stdout, "data");
      stdout.write(messages.map((m) => encodeLinkFrame(m)).join(""));
      await read;
    },
  };
  links.push(link);
  stdin.on("data", (chunk: Buffer) => {
    for (const msg of decoder.push(chunk) as ServerToRunnerMessage[]) {
      if (msg.type === "hello") stdout.write(encodeLinkFrame(welcome()) ?? "");
      if (msg.type === "command") link.commands.push({ id: msg.id, name: msg.command.name });
    }
  });
  stdin.on("finish", exit);
  return {
    stdin,
    stdout,
    stderr: null,
    kill: exit,
    onExit: (listener) => {
      if (exited) listener(0);
      else exitListeners.push(listener);
    },
  };
}

async function connect(): Promise<ScriptedLink> {
  client = new RunnerClient({
    home: dir,
    lockFile: join(dir, "runner.json"),
    launch: null,
    db: database.db,
    store,
    link: { kind: "exec", start: scriptedLink },
  });
  await client.start();
  const link = links.at(-1);
  if (!link) throw new Error("no link");
  return link;
}

const send: RunnerCommandOf<"session.send"> = {
  name: "session.send",
  sessionId: "s1",
  input: { text: "hi", attachments: [] },
};

describe("a runner command's deadline (#280)", () => {
  it("re-arms from the runner's progress, so a long wait is not charged to the send", async () => {
    const link = await connect();
    vi.useFakeTimers();
    const progress: RunnerStepProgress[] = [];
    const request = client?.request(send, 300, {
      rearmOnProgressMs: 1_000,
      onProgress: (p) => progress.push(p),
    });
    await vi.advanceTimersByTimeAsync(0);
    const id = link.commands.at(-1)?.id;
    if (!id || !request) throw new Error("no command");

    // 200 ms in the checkpoint, then the step begins: past the initial 300 ms the old deadline
    // would have failed the send while it was merely waiting.
    await vi.advanceTimersByTimeAsync(200);
    await link.write([{ type: "progress", id, step: "send", waitedMs: 200 }]);
    await vi.advanceTimersByTimeAsync(500);
    await link.write([{ type: "result", id, ok: true, result: {} }]);

    await expect(request).resolves.toEqual({});
    expect(progress).toEqual([{ step: "send", waitedMs: 200 }]);
  });

  it("times out on the wait allowance when the runner never dequeues, and says so", async () => {
    await connect();
    vi.useFakeTimers();
    const request = client?.request(send, 300);
    if (!request) throw new Error("no request");
    const outcome = expect(request).rejects.toThrow(/step=waiting elapsed=\d+ms budget=300ms/);
    await vi.advanceTimersByTimeAsync(300);
    await outcome;
  });

  it("never calls a command that has no queue waiting", async () => {
    await connect();
    vi.useFakeTimers();
    const request = client?.request({ name: "workspace.remove", repoPath: "/r", path: "/w" }, 300);
    if (!request) throw new Error("no request");
    const outcome = expect(request).rejects.toThrow(/workspace\.remove timed out \(step=running/);
    await vi.advanceTimersByTimeAsync(300);
    await outcome;
  });

  it("stops waiting at once when the caller aborts, instead of holding the deadline", async () => {
    await connect();
    vi.useFakeTimers();
    const controller = new AbortController();
    const request = client?.request(send, 300_000, { signal: controller.signal });
    if (!request) throw new Error("no request");
    const outcome = expect(request).rejects.toThrow(/session\.send cancelled/);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await outcome;
  });

  it("times out on the send's own budget after dequeue, naming step, elapsed and wait", async () => {
    const link = await connect();
    vi.useFakeTimers();
    const request = client?.request(send, 300, { rearmOnProgressMs: 500 });
    if (!request) throw new Error("no request");
    const outcome = expect(request).rejects.toThrow(
      /step=send elapsed=\d+ms budget=500ms waited=600ms/,
    );
    await vi.advanceTimersByTimeAsync(0);
    const id = link.commands.at(-1)?.id;
    if (!id) throw new Error("no command");
    await link.write([{ type: "progress", id, step: "send", waitedMs: 200 }]);
    // 400 ms after dequeue: within the send's 500 ms, though 700 ms past the first deadline.
    await vi.advanceTimersByTimeAsync(400);
    // A repeated progress doesn't extend the deadline a second time.
    await link.write([{ type: "progress", id, step: "send", waitedMs: 600 }]);
    await vi.advanceTimersByTimeAsync(100);
    await outcome;
  });
});
