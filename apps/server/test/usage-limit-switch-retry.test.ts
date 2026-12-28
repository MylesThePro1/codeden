import {
  type AgentEvent,
  agentEventToNewEvent,
  type ErrorInfo,
  type ProviderInfo,
  type Session,
  Settings,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoleLimitSwitch } from "../src/services/orchestration/role-limit-switch";
import { AutoRetry } from "../src/services/sessions/auto-retry";
import { SessionLimited } from "../src/services/sessions/limited";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

const T = "thread-1";
const now = Date.parse("2026-12-13T12:00:00.000Z");
const later = (ms: number) => new Date(now + ms).toISOString();

const provider = (id: string, models: { id: string }[]): ProviderInfo =>
  ({
    id,
    displayName: id,
    capabilities: { readOnly: true, reasoningEffort: true },
    models: models.map((m) => ({ id: m.id, label: m.id, efforts: [], free: true })),
  }) as unknown as ProviderInfo;

const input: UserInput = { text: "fix the bug", attachments: [], from: "user" };
const settle = () => new Promise((r) => setTimeout(r, 0));

function usageLimit(retryAt: string | null): ErrorInfo {
  return {
    kind: "usage_limit",
    message: "limit reached",
    ...(retryAt ? { retryAt } : {}),
  } as ErrorInfo;
}

describe("usage limit: switch model and continue the turn (#502)", () => {
  let env: GithubEnv;
  let settings: Settings;
  let sent: Array<{ sessionId: string; input: UserInput }>;
  let queued: Array<{ id: string; messages: unknown[] }>;
  let switcher: RoleLimitSwitch;
  let retry: AutoRetry;
  let limited: SessionLimited;
  let turnNo = 0;

  const agent = (sessionId: string, ...events: AgentEvent[]) =>
    env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e)));

  const failTurn = (sessionId: string, error: ErrorInfo) => {
    const turnId = `u${++turnNo}`;
    agent(
      sessionId,
      { type: "turn.started", threadId: T, turnId },
      { type: "turn.failed", threadId: T, turnId, error },
    );
    return turnId;
  };

  const newSession = (over: Partial<Session> = {}) => {
    const s = env.addSession({
      status: "running",
      role: "agent",
      provider: "opencode",
      model: "a",
      rootThreadId: T,
      ...over,
    });
    agent(s.id, { type: "thread.started", thread: { id: T } });
    return s.id;
  };

  beforeEach(() => {
    env = createGithubEnv();
    settings = Settings.parse({
      providers: {
        agent: {
          provider: "opencode",
          model: "a",
          models: [
            { provider: "opencode", model: "a" },
            { provider: "opencode", model: "b" },
          ],
        },
        autoSwitchOnLimit: true,
      },
    });
    sent = [];
    queued = [];
    turnNo = 0;

    limited = new SessionLimited({
      store: env.store,
      repo: env.repo,
      gate: { check: () => ({ ok: true }) },
      send: async (sessionId, sendInput) => {
        sent.push({ sessionId, input: sendInput });
      },
      flush: async () => {},
      stopSession: async (id) => {
        env.repo.update(id, (s) => ({ ...s, status: "stopped", limited: null }));
      },
      now: () => now,
    });

    retry = new AutoRetry({
      db: env.db.db,
      store: env.store,
      repo: env.repo,
      inbox: env.inbox,
      settings: () => settings,
      send: async (sessionId, sendInput) => {
        sent.push({ sessionId, input: sendInput });
      },
      delaysMs: [30, 30, 30],
      usageMarginMs: 10,
      enterLimited: (sessionId, entry) => limited.enter(sessionId, entry),
      now: () => now,
    });

    switcher = new RoleLimitSwitch({
      store: env.store as never,
      repo: env.repo as never,
      roles: { fallBack: vi.fn(async () => undefined) } as never,
      inbox: env.inbox as never,
      projects: { get: () => undefined } as never,
      settings: { get: () => settings } as never,
      timezone: () => "UTC",
      runner: {
        providers: () => [provider("opencode", [{ id: "a" }, { id: "b" }])],
      } as never,
      sessions: {
        update: async (id: string, req: Partial<Session>) => {
          env.repo.update(id, (s) => ({ ...s, ...req }) as Session);
          return env.repo.find(id)!.session;
        },
        adoptQueued: (id: string, messages: unknown[]) => {
          const s = env.repo.find(id)?.session;
          // Mirror the real guard: a limited session's queue is not delivered.
          if (s?.limited) return;
          queued.push({ id, messages });
        },
        stopKeepingQueue: async () => [],
        handoff: async () => ({ sessionId: "s2" }),
        stop: async (id: string) => env.repo.find(id)!.session,
      } as never,
      now: () => now,
      // Prevent the all-limited wait timer from looping under fake timers.
      setTimer: () => 0 as unknown,
      clearTimer: () => {},
    });

    // Wire both like the real system: both listen to store events.
    retry.start();
    limited.start();
    env.store.subscribe((events) => switcher.onEvents(events));
  });

  afterEach(async () => {
    retry.stop();
    limited.stop();
    await env.close();
  });

  it("case 1: resends the failed turn to B and cancels the old-model retry (limit has a reset time)", async () => {
    const id = newSession();
    // The message that was being worked on when the limit hit.
    switcher.sending(env.repo.find(id)!.session, input, "user");

    failTurn(id, usageLimit(later(60 * 60_000))); // resets in 1 hour
    await switcher.idle();
    await settle();
    await settle();

    const session = env.repo.find(id)!.session;
    // Switched to B.
    expect(session.model).toBe("b");
    // The unfinished turn was sent again to B (not left idle).
    expect(queued.length + sent.length).toBeGreaterThan(0);
    // The planned retry on the old model must not still be pending.
    expect(retry.pending()).toEqual([]);
  });

  it("case 2: resends the failed turn to B (limit has no reset time)", async () => {
    const id = newSession();
    switcher.sending(env.repo.find(id)!.session, input, "user");

    failTurn(id, usageLimit(null)); // no reset time
    await switcher.idle();
    await settle();
    await settle();

    const session = env.repo.find(id)!.session;
    // Switched to B.
    expect(session.model).toBe("b");
    // The unfinished turn was sent again to B (not left idle).
    expect(queued.length + sent.length).toBeGreaterThan(0);
    // No duplicate send.
    expect(queued.length + sent.length).toBe(1);
    // No pending retry on the old model.
    expect(retry.pending()).toEqual([]);
  });
});
