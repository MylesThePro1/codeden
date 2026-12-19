import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerCommandOf, RunnerEvent } from "@codeden/contracts";
import type { ProviderAdapter, ProviderRegistry, ProviderSession } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionHost } from "../src/session-host";

/**
 * Start-path correctness on the runner (#114 follow-up): a hung `openSession` must not hold
 * its place forever, and a start still opening must be cancellable via stop/drain/closeAll
 * instead of answering `unknown_session` and then opening anyway.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class StubSession implements ProviderSession {
  closed = false;
  readonly events: AsyncIterable<never> = {
    [Symbol.asyncIterator]: async function* () {},
  };
  async send(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async respond(): Promise<void> {}
  async close(): Promise<void> {
    this.closed = true;
  }
  resumeToken(): string | undefined {
    return "tok";
  }
}

let dir: string;
let sessions: StubSession[];
let openImpl: () => Promise<ProviderSession>;
let host: SessionHost;
let events: RunnerEvent[];

function makeHost(opts: { openTimeoutMs?: number } = {}): SessionHost {
  const adapter = {
    id: "stub",
    displayName: "Stub",
    capabilities: () => ({}),
    models: () => [],
    detect: async () => ({}),
    openSession: () => openImpl(),
  } as unknown as ProviderAdapter;
  const registry = {
    get: (id: string) => (id === "stub" ? adapter : undefined),
    list: () => [adapter],
  } as unknown as ProviderRegistry;
  return new SessionHost(registry, (e) => events.push(e), opts);
}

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
  checkpoints: false,
});

const delayed = (ms: number) => async (): Promise<ProviderSession> => {
  await sleep(ms);
  const s = new StubSession();
  sessions.push(s);
  return s;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-host-start-"));
  sessions = [];
  events = [];
  openImpl = delayed(10);
  host = makeHost();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("runner start path (#114)", () => {
  it("times out a hung openSession, emits step/elapsed/retry, and frees the opening", async () => {
    openImpl = () => new Promise<ProviderSession>(() => {});
    host = makeHost({ openTimeoutMs: 120 });
    const started = host.start(startCmd("hung"));
    const settled = await Promise.race([
      started.then(
        () => "resolved",
        (e: Error) => `rejected:${e.message}`,
      ),
      sleep(3_000).then(() => "pending"),
    ]);
    expect(settled).toMatch(/^rejected:/);
    expect(settled).toContain("step=opening");
    expect(settled).toContain("elapsed=");
    expect(settled).toMatch(/retry/i);
    const crashed = events.find(
      (e) => e.kind === "session.process" && e.state === "crashed" && e.sessionId === "hung",
    );
    expect(crashed?.kind === "session.process" ? crashed.error?.message : "").toContain(
      "step=opening",
    );
    // The opening was freed: the same session can be started again.
    openImpl = delayed(10);
    const again = await host.start(startCmd("hung"));
    expect(again.resumeToken).toBe("tok");
    expect(host.list().map((s) => s.sessionId)).toEqual(["hung"]);
  }, 10_000);

  it("cancels an opening start on stop instead of hosting it afterwards", async () => {
    openImpl = delayed(250);
    const started = host.start(startCmd("stopme"));
    await sleep(20);
    await host.stop("stopme");
    await expect(started).rejects.toMatchObject({ code: "cancelled" });
    await sleep(350);
    expect(host.list()).toEqual([]);
    // The session that eventually opened was closed, not hosted.
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.closed).toBe(true);
  }, 10_000);

  it("cancels opening starts on drain and on closeAll", async () => {
    openImpl = delayed(250);
    const a = host.start(startCmd("drainme"));
    const b = host.start(startCmd("closeme"));
    await sleep(20);
    await host.drain(1_000);
    await expect(a).rejects.toMatchObject({ code: "cancelled" });
    await host.closeAll();
    await expect(b).rejects.toMatchObject({ code: "cancelled" });
    await sleep(350);
    expect(host.list()).toEqual([]);
  }, 10_000);

  it("still refuses a duplicate start while the first is opening", async () => {
    openImpl = delayed(200);
    const first = host.start(startCmd("dup"));
    await sleep(10);
    await expect(host.start(startCmd("dup"))).rejects.toMatchObject({ code: "session_exists" });
    await first;
    await host.stop("dup");
  }, 10_000);
});
