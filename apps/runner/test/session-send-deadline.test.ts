import { rmSync } from "node:fs";
import type { RunnerCommandOf, RunnerToServerMessage } from "@codeden/contracts";
import type { ProviderAdapter, ProviderRegistry, ProviderSession } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The send deadline starts at dequeue (#280): a send held by the previous turn's checkpoint
 * chain reports its step beginning only once the chain is done, and the server re-arms its
 * deadline from that report; the message itself then goes to the provider.
 */

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

const mocks = vi.hoisted(() => ({
  checkpoint: undefined as (() => Promise<CheckpointInfo>) | undefined,
  order: [] as string[],
}));

vi.mock("../src/git/checkpoints", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/git/checkpoints")>();
  return {
    ...actual,
    createCheckpoint: async (...args: Parameters<typeof actual.createCheckpoint>) =>
      mocks.checkpoint ? mocks.checkpoint() : actual.createCheckpoint(...args),
  };
});

import { executeCommand, type RunnerCore } from "../src/commands";
import { ServerConnection } from "../src/connection";
import type { CheckpointInfo } from "../src/git/checkpoints";
import { SessionHost } from "../src/session-host";
import { makeRepo } from "./helpers";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class StubSession implements ProviderSession {
  readonly events: AsyncIterable<never> = {
    [Symbol.asyncIterator]: async function* () {
      await new Promise(() => undefined);
    },
  };
  async send(): Promise<void> {
    mocks.order.push("provider.send");
  }
  async interrupt(): Promise<void> {}
  async respond(): Promise<void> {}
  async close(): Promise<void> {}
  resumeToken(): string | undefined {
    return "tok";
  }
}

let dir: string;
let host: SessionHost;
let checkpoint: Deferred<CheckpointInfo>;
let checkpointBegan: Deferred<void>;

beforeEach(() => {
  dir = makeRepo();
  checkpoint = deferred<CheckpointInfo>();
  checkpointBegan = deferred<void>();
  mocks.order = [];
  mocks.checkpoint = async () => {
    checkpointBegan.resolve();
    const info = await checkpoint.promise;
    mocks.order.push("checkpoint");
    return info;
  };
  const adapter = {
    id: "stub",
    displayName: "Stub",
    capabilities: () => ({}),
    models: () => [],
    detect: async () => ({}),
    openSession: async () => new StubSession(),
  } as unknown as ProviderAdapter;
  const registry = {
    get: (id: string) => (id === "stub" ? adapter : undefined),
    list: () => [adapter],
  } as unknown as ProviderRegistry;
  host = new SessionHost(registry, () => undefined, { idleSuspendSweepMs: 0 });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const startCmd = (sessionId: string): RunnerCommandOf<"session.start"> => ({
  name: "session.start",
  sessionId,
  providerId: "stub",
  options: {
    sessionId,
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
  },
});

const sendCmd = (sessionId: string): RunnerCommandOf<"session.send"> => ({
  name: "session.send",
  sessionId,
  input: { text: "next", attachments: [] },
});

describe("a send's deadline starts at dequeue (#280)", () => {
  it("reports the step only after the checkpoint chain, before the provider send", async () => {
    await host.start(startCmd("s1"));
    await checkpointBegan.promise;
    const progress: Array<{ step: string; waitedMs: number }> = [];
    const sent = host.send(sendCmd("s1"), (step, waitedMs) => {
      mocks.order.push("progress");
      progress.push({ step, waitedMs });
    });
    await sleep(20);
    // Still waiting on the checkpoint: nothing reported, nothing sent.
    expect(mocks.order).toEqual([]);
    expect(progress).toEqual([]);

    checkpoint.resolve({
      index: 0,
      ref: "refs/codeden/checkpoints/s1/0",
      commit: "0".repeat(40),
      createdAt: new Date().toISOString(),
    });
    await sent;
    expect(mocks.order).toEqual(["checkpoint", "progress", "provider.send"]);
    expect(progress).toHaveLength(1);
    expect(progress[0]?.step).toBe("send");
    expect(progress[0]?.waitedMs).toBeGreaterThanOrEqual(0);
  }, 10_000);

  it("carries a command's dequeue to the server as a progress message", async () => {
    const sent: RunnerToServerMessage[] = [];
    const ws = {
      readyState: 1,
      send: (data: string) => sent.push(JSON.parse(data)),
      raw: {},
    } as unknown as ConstructorParameters<typeof ServerConnection>[0];
    const core = {
      isDraining: () => false,
      host: {
        send: async (_cmd: unknown, onDequeued?: (step: string, waitedMs: number) => void) =>
          onDequeued?.("send", 1_234),
      },
    } as unknown as RunnerCore;
    const conn = new ServerConnection(ws, core, () => undefined);
    await conn.handle({
      type: "command",
      id: "req-1",
      command: { name: "session.send", sessionId: "s1", input: { text: "hi", attachments: [] } },
    });
    expect(sent).toEqual([
      { type: "progress", id: "req-1", step: "send", waitedMs: 1_234 },
      { type: "result", id: "req-1", ok: true, result: {} },
    ]);
  });

  it("refuses a send while draining, so the drain is not held open by a new turn", async () => {
    let sends = 0;
    const core = {
      isDraining: () => true,
      host: {
        send: async () => {
          sends++;
        },
      },
    } as unknown as RunnerCore;
    await expect(executeCommand(core, sendCmd("s1"), {})).rejects.toMatchObject({
      code: "draining",
    });
    expect(sends).toBe(0);
  });

  it("runs the send through executeCommand's progress hook", async () => {
    const progress: Array<[string, number]> = [];
    const core = {
      isDraining: () => false,
      host: {
        send: async (_cmd: unknown, onDequeued?: (step: string, waitedMs: number) => void) =>
          onDequeued?.("send", 42),
      },
    } as unknown as RunnerCore;
    await executeCommand(core, sendCmd("s1"), {
      progress: (step, waitedMs) => progress.push([step, waitedMs]),
    });
    expect(progress).toEqual([["send", 42]]);
  });
});
