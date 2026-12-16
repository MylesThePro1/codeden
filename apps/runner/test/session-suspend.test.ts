import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerCommandOf, RunnerEvent, SessionOptions } from "@codeden/contracts";
import { FakeProvider, ProviderRegistry } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { SessionHost } from "../src/session-host";
import { CheckRunner } from "../src/workspace/checks";

/**
 * Idle suspension at the runner (#99): the host suspends a session past its idle threshold (or
 * under memory pressure, longest-idle first), never during a turn or other background work,
 * never for an exempt role, and the next send resumes it. The clock is injected, so these are
 * exact rather than timed.
 */

let dir: string;
let now: number;
const hosts: SessionHost[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-suspend-"));
  now = 1_000_000;
});

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.closeAll().catch(() => undefined)));
  rmSync(dir, { recursive: true, force: true });
});

function makeHost(
  opts: ConstructorParameters<typeof SessionHost>[2] = {},
  provider: FakeProvider = new FakeProvider(),
) {
  const events: RunnerEvent[] = [];
  const registry = new ProviderRegistry([provider]);
  const host = new SessionHost(registry, (e) => events.push(e), {
    idleSuspendSweepMs: 0,
    now: () => now,
    ...opts,
  });
  hosts.push(host);
  return { host, events, registry };
}

const options = (sessionId: string, extra: Partial<SessionOptions> = {}): SessionOptions => ({
  sessionId,
  role: "agent",
  cwd: dir,
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
  ...extra,
});

const startCmd = (
  sessionId: string,
  extra: Partial<SessionOptions> = {},
  input?: string,
): RunnerCommandOf<"session.start"> => ({
  name: "session.start",
  sessionId,
  providerId: "fake",
  options: options(sessionId, extra),
  ...(input ? { input: { text: input, attachments: [] } } : {}),
});

const agentEvents = (events: RunnerEvent[], sessionId: string) =>
  events.flatMap((e) => (e.kind === "agent" && e.sessionId === sessionId ? [e.event] : []));

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const stateOf = (host: SessionHost, sessionId: string) =>
  host.list().find((s) => s.sessionId === sessionId)?.state;

async function started(
  host: SessionHost,
  events: RunnerEvent[],
  sessionId: string,
  extra: Partial<SessionOptions> = {},
) {
  const { resumeToken } = await host.start(startCmd(sessionId, extra, "hello"));
  await until(
    () =>
      agentEvents(events, sessionId).some(
        (e) => e.type === "turn.completed" && e.threadId === `${sessionId}:thread-root`,
      ),
    "first turn to end",
  );
  return resumeToken;
}

describe("idle suspension (runner sweep)", () => {
  it("suspends past the threshold and resumes on the next send, token unchanged", async () => {
    const { host, events } = makeHost();
    const token = await started(host, events, "s1", { idleSuspendMs: 1000 });
    expect(token).toBe("fake-s1");
    expect(stateOf(host, "s1")).toBe("idle");

    await host.suspendIdle(now + 999);
    expect(stateOf(host, "s1")).toBe("idle");
    await host.suspendIdle(now + 1000);
    expect(stateOf(host, "s1")).toBe("suspended");
    expect(host.list()[0]?.resumeToken).toBe("fake-s1");

    await host.send({
      name: "session.send",
      sessionId: "s1",
      input: { text: "again", attachments: [] },
    });
    await until(() => stateOf(host, "s1") === "idle", "second turn to end");
    expect(
      agentEvents(events, "s1").some(
        (e) =>
          e.type === "item.completed" &&
          e.item.kind === "notice" &&
          e.item.code === "provider_suspended",
      ),
    ).toBe(true);
    expect(host.list()[0]?.resumeToken).toBe("fake-s1");
  });

  it("0 disables suspension entirely", async () => {
    const { host, events } = makeHost();
    await started(host, events, "s1", { idleSuspendMs: 0 });
    await host.suspendIdle(now + 86_400_000);
    expect(stateOf(host, "s1")).toBe("idle");
  });

  it("exempt roles stay hosted by default; an explicit threshold still wins", async () => {
    const { host, events } = makeHost({ idleSuspendMs: 1000 });
    await started(host, events, "pm1", { role: "pm" });
    await started(host, events, "ag1", {});
    await host.suspendIdle(now + 60_000);
    expect(stateOf(host, "pm1")).toBe("idle");
    expect(stateOf(host, "ag1")).toBe("suspended");

    await started(host, events, "pm2", { role: "pm", idleSuspendMs: 1000 });
    await host.suspendIdle(now + 60_000);
    expect(stateOf(host, "pm2")).toBe("suspended");
  });

  it("never suspends during a running turn (an open approval)", async () => {
    const { host, events } = makeHost();
    await host.start(startCmd("s1", { idleSuspendMs: 1000 }, "please [approval]"));
    await until(
      () =>
        agentEvents(events, "s1").some(
          (e) => e.type === "item.started" && e.item.kind === "approval_request",
        ),
      "approval to open",
    );
    await host.suspendIdle(now + 86_400_000);
    expect(stateOf(host, "s1")).toBe("running");

    const asked = agentEvents(events, "s1").find(
      (e) => e.type === "item.started" && e.item.kind === "approval_request",
    );
    if (asked?.type !== "item.started" || asked.item.kind !== "approval_request") {
      throw new Error("approval missing");
    }
    await host.respond({
      name: "session.respond",
      sessionId: "s1",
      requestId: asked.item.requestId,
      response: { kind: "approval", decision: "allow_once" },
    });
    await until(() => stateOf(host, "s1") === "idle", "turn to end");
    await host.suspendIdle(now + 86_400_000);
    expect(stateOf(host, "s1")).toBe("suspended");
  });

  it("never suspends under runner-owned background work", async () => {
    let busy = true;
    const { host, events } = makeHost({ backgroundBusy: () => busy });
    await started(host, events, "s1", { idleSuspendMs: 1000 });
    await host.suspendIdle(now + 60_000);
    expect(stateOf(host, "s1")).toBe("idle");
    busy = false;
    await host.suspendIdle(now + 60_000);
    expect(stateOf(host, "s1")).toBe("suspended");
  });

  it("a provider without resumable is never asked to suspend", async () => {
    class NotResumable extends FakeProvider {
      override capabilities() {
        return { ...super.capabilities(), resumable: false };
      }
    }
    const { host, events } = makeHost({}, new NotResumable());
    await started(host, events, "s1", { idleSuspendMs: 1000 });
    await host.suspendIdle(now + 60_000);
    expect(stateOf(host, "s1")).toBe("idle");
  });

  it("under memory pressure, suspends longest-idle first until the reserve is met", async () => {
    // Free readings: below the reserve for the first look, above it after one suspension.
    let freeCalls = 0;
    const mib = 1024 * 1024;
    const { host, events } = makeHost({
      freeMemoryBytes: () => (++freeCalls === 1 ? 10 * mib : 500 * mib),
    });
    host.setIdleSuspendMemoryReserveMiB(100);
    await started(host, events, "old", { idleSuspendMs: 3_600_000 });
    now += 10_000;
    await started(host, events, "new", { idleSuspendMs: 3_600_000 });

    await host.suspendIdle(now);
    expect(stateOf(host, "old")).toBe("suspended");
    expect(stateOf(host, "new")).toBe("idle");
  });

  it("a reserve of 0 turns the pressure trigger off", async () => {
    const { host, events } = makeHost({ freeMemoryBytes: () => 0 });
    host.setIdleSuspendMemoryReserveMiB(0);
    await started(host, events, "s1", { idleSuspendMs: 3_600_000 });
    await host.suspendIdle(now);
    expect(stateOf(host, "s1")).toBe("idle");
  });

  it("a suspended session is simply not hosted after a runner restart (no phantom running)", async () => {
    const { host, events } = makeHost();
    await started(host, events, "s1", { idleSuspendMs: 1000 });
    await host.suspendIdle(now + 5000);
    expect(stateOf(host, "s1")).toBe("suspended");
    await host.closeAll();

    const restarted = makeHost().host;
    expect(restarted.list()).toEqual([]);
    // The server's next send lands here as unknown_session and resumes through the token,
    // exactly as after any runner exit (covered end-to-end by the server suites).
    await expect(
      restarted.send({
        name: "session.send",
        sessionId: "s1",
        input: { text: "again", attachments: [] },
      }),
    ).rejects.toMatchObject({ code: "unknown_session" });
  });
});

describe("checks are background work for suspension", () => {
  it("CheckRunner.isBusy tracks the running check", async () => {
    const supervisor = new ProcessSupervisor();
    const checks = new CheckRunner(supervisor);
    const running = checks.run({
      name: "check.run",
      sessionId: "s1",
      cwd: dir,
      // A sleeper cross-platform enough for a test: PowerShell Start-Sleep / POSIX sleep.
      command: process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30",
      timeoutMs: 60_000,
    });
    running.catch(() => undefined);
    await until(() => checks.isBusy("s1"), "check to be running");
    expect(checks.isBusy("s1")).toBe(true);
    expect(checks.isBusy("other")).toBe(false);
    expect(checks.cancel("s1")).toBe(true);
    await running.catch(() => undefined);
    await until(() => !checks.isBusy("s1"), "check slot to free");
    await supervisor.killAll(false);
  }, 20_000);
});
