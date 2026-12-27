import {
  type AgentEvent,
  agentEventToNewEvent,
  defaultSettings,
  type ErrorInfo,
  FACTORY_STARTER,
  type Settings,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TurnRecord } from "../src/events/reducer/types";
import {
  AutoRetry,
  continueMessage,
  inAbout,
  planRetry,
} from "../src/services/sessions/auto-retry";
import { SessionLimited } from "../src/services/sessions/limited";
import { sampleSession } from "./helpers";
import { createGithubEnv, type GithubEnv } from "./support/github-env";
import { MemoryProjection } from "./support/memory-projection";

const T = "t-root";
const transient: ErrorInfo = {
  message: "API overloaded (529)",
  kind: "transient",
  retryable: true,
};
const usage = (retryAt: string): ErrorInfo => ({
  message: "Usage limit",
  kind: "usage_limit",
  retryable: true,
  retryAt,
});

describe("the reducer leaves passing failures of agent sessions to auto-retry", () => {
  const fail = (role: "agent" | "pm", error: ErrorInfo) => {
    const p = new MemoryProjection();
    p.addSession({ ...sampleSession, role, status: "starting", projectId: "p1" });
    p.apply(
      "s1",
      { type: "thread.started", thread: { id: T } },
      { type: "turn.started", threadId: T, turnId: "u1" },
      { type: "turn.failed", threadId: T, turnId: "u1", error },
    );
    return { status: p.session().status, inbox: [...p.inbox.values()].map((i) => i.kind) };
  };

  it("keeps the session idle with no inbox item for transient failures and usage limits", () => {
    expect(fail("agent", transient)).toEqual({ status: "idle", inbox: [] });
    expect(fail("agent", usage("2026-11-10T20:00:00.000Z"))).toEqual({ status: "idle", inbox: [] });
    expect(
      fail("agent", {
        message: "server_error: Upstream request failed: Endpoint is unavailable.",
        kind: "endpoint_unavailable",
        retryable: true,
      }),
    ).toEqual({ status: "idle", inbox: [] });
  });

  it("fails everything else, and role sessions, at once", () => {
    expect(fail("agent", { message: "boom" })).toEqual({ status: "failed", inbox: ["run_failed"] });
    expect(fail("pm", transient)).toEqual({ status: "failed", inbox: ["run_failed"] });
  });

  it("keeps a sign-in failure idle with the provider's item, whoever the session is", () => {
    // Only the user can sign in again: the session stays usable, and the item says why (#373).
    expect(fail("agent", { message: "x", kind: "auth" })).toEqual({
      status: "idle",
      inbox: ["message"],
    });
    expect(fail("pm", { message: "x", kind: "auth" })).toEqual({
      status: "idle",
      inbox: ["message"],
    });
  });
});

describe("planRetry", () => {
  const turn = (
    id: string,
    at: string,
    error: ErrorInfo | null,
    status = "failed",
  ): TurnRecord => ({
    id,
    sessionId: "s1",
    threadId: T,
    status: status as TurnRecord["status"],
    startedAt: at,
    completedAt: at,
    error,
    usage: null,
  });
  const session = { ...sampleSession, status: "idle" as const, rootThreadId: T };
  const opts = { enabled: true, delaysMs: [20_000, 90_000, 300_000], usageMarginMs: 60_000 };
  const at = "2026-11-10T10:00:00.000Z";
  const t0 = Date.parse(at);

  it("backs off 20 s, 90 s and 5 min, then gives up", () => {
    const one = [turn("u3", at, transient), turn("u2", at, null, "completed")];
    expect(planRetry(session, one, opts)).toMatchObject({
      action: "retry",
      attempt: 1,
      at: t0 + 20_000,
    });
    const three = [turn("u4", at, transient), turn("u3", at, transient), turn("u2", at, transient)];
    expect(planRetry(session, three, opts)).toMatchObject({ attempt: 3, at: t0 + 300_000 });
    const four = [turn("u5", at, transient), ...three];
    expect(planRetry(session, four, opts)).toMatchObject({ action: "give_up", exhausted: true });
  });

  it("waits a minute past a usage limit's reset, and gives up without a reset time", () => {
    const resets = "2026-11-10T15:00:00.000Z";
    expect(planRetry(session, [turn("u2", at, usage(resets))], opts)).toMatchObject({
      action: "retry",
      at: Date.parse(resets) + 60_000,
    });
    const unknown = { message: "limit", kind: "usage_limit" as const };
    expect(planRetry(session, [turn("u2", at, unknown)], opts)).toMatchObject({
      action: "give_up",
      exhausted: false,
    });
  });

  it("does nothing once a newer turn ran, the session isn't idle, or it's an orchestrator", () => {
    const failed = [turn("u2", at, transient)];
    expect(planRetry(session, [turn("u3", at, null, "running"), ...failed], opts).action).toBe(
      "none",
    );
    expect(planRetry({ ...session, status: "stopped" }, failed, opts).action).toBe("none");
    expect(planRetry({ ...session, role: "orchestrator" }, failed, opts).action).toBe("none");
    expect(planRetry(session, [turn("u2", at, { message: "boom" })], opts).action).toBe("none");
  });

  it("leaves a dead endpoint to the switcher, but finalizes it when switching is off or after a restart", () => {
    const endpoint: ErrorInfo = {
      message: "server_error: Upstream request failed: Endpoint is unavailable.",
      kind: "endpoint_unavailable",
      retryable: true,
    };
    const failed = [turn("u2", at, endpoint)];
    // While automatic switching is on, its bounded retry owns the recovery.
    expect(planRetry(session, failed, opts).action).toBe("none");
    expect(planRetry(session, failed, { ...opts, autoSwitch: true }).action).toBe("none");
    // Off: the session fails as any other, with the usual run_failed item (give_up).
    expect(planRetry(session, failed, { ...opts, autoSwitch: false })).toMatchObject({
      action: "give_up",
      exhausted: false,
    });
    // After a restart its pending recovery is gone: finalize instead of stranding it idle.
    expect(planRetry(session, failed, { ...opts, endpointRestart: true })).toMatchObject({
      action: "give_up",
      exhausted: false,
    });
  });

  it("does nothing for a session already Limited (the limited service owns it)", () => {
    const limitedSession = {
      ...session,
      limited: {
        turnId: "u1",
        error: transient,
        since: at,
        resetsAt: null,
        choice: null,
        snoozedUntil: null,
      },
    };
    expect(planRetry(limitedSession, [turn("u2", at, transient)], opts).action).toBe("none");
    expect(
      planRetry(limitedSession, [turn("u2", at, transient)], { ...opts, enabled: false }).action,
    ).toBe("none");
  });

  it("fails as before when switched off", () => {
    expect(
      planRetry(session, [turn("u2", at, transient)], { ...opts, enabled: false }),
    ).toMatchObject({ action: "give_up", exhausted: false });
  });

  it("words the wait and the continue message", () => {
    expect(inAbout(20_000)).toBe("in 20s");
    expect(inAbout(90_000)).toBe("in 2 min");
    expect(inAbout(2 * 3_600_000 + 15 * 60_000)).toBe("in about 2 h 15 min");
    expect(continueMessage(transient)).toBe(
      "Previous turn stopped (API overloaded (529)); continue where you left off.",
    );
    expect(continueMessage(usage(at))).toBe(
      "Previous turn stopped (usage limit reached); continue where you left off.",
    );
  });
});

describe("AutoRetry", () => {
  let env: GithubEnv;
  let settings: Settings;
  let sent: Array<{ sessionId: string; input: UserInput }>;
  let retry: AutoRetry;
  let turnNo = 0;

  let limited: SessionLimited;

  const make = () => {
    limited = new SessionLimited({
      store: env.store,
      repo: env.repo,
      gate: { check: () => ({ ok: true }) },
      send: async (sessionId, input) => {
        sent.push({ sessionId, input });
      },
      flush: async () => {},
      stopSession: async (id) => {
        env.repo.update(id, (s) => ({ ...s, status: "stopped", limited: null }));
      },
    });
    return new AutoRetry({
      db: env.db.db,
      store: env.store,
      repo: env.repo,
      inbox: env.inbox,
      settings: () => settings,
      send: async (sessionId, input) => {
        sent.push({ sessionId, input });
      },
      delaysMs: [30, 30, 30],
      usageMarginMs: 10,
      enterLimited: (sessionId, entry) => limited.enter(sessionId, entry),
    });
  };

  const limitedNotice = (id: string, turnId: string) => {
    const item = env.repo.item(id, `limited-${turnId}`)?.item;
    return item?.kind === "notice" ? item : undefined;
  };

  beforeEach(() => {
    env = createGithubEnv();
    settings = defaultSettings();
    sent = [];
    turnNo = 0;
    retry = make();
    retry.start();
    limited.start();
  });
  afterEach(async () => {
    retry.stop();
    limited.stop();
    await env.close();
  });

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
  const newSession = () => {
    const s = env.addSession({ status: "running" });
    agent(s.id, { type: "thread.started", thread: { id: T } });
    return s.id;
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("timed out");
      await wait(10);
    }
  };
  const notice = (id: string, turnId: string) => {
    const item = env.repo.item(id, `auto-retry-${turnId}`)?.item;
    return item?.kind === "notice" ? item : undefined;
  };
  const runFailed = () => env.inbox.list().filter((i) => i.kind === "run_failed");

  it("continues the session after a transient failure, and says so in the transcript", async () => {
    const id = newSession();
    const turnId = failTurn(id, transient);
    await until(() => sent.length === 1);
    expect(sent[0]).toEqual({
      sessionId: id,
      input: {
        text: "Previous turn stopped (API overloaded (529)); continue where you left off.",
        attachments: [],
        from: "codeden",
      },
    });
    expect(notice(id, turnId)?.message).toMatch(
      /^Retrying automatically in 1s \(attempt 1 of 3\)\.$/,
    );
    expect(env.repo.get(id).status).toBe("idle");
    expect(runFailed()).toEqual([]);
  });

  it("gives up after three retries in a row and goes Limited instead of failing", async () => {
    const id = newSession();
    for (let n = 1; n <= 3; n++) {
      failTurn(id, transient);
      await until(() => sent.length === n);
    }
    const last = failTurn(id, transient);
    await until(() => env.repo.get(id).limited !== null && env.repo.get(id).limited !== undefined);
    expect(sent).toHaveLength(3);
    // Not a generic failure (#89): idle with the limited state, reason and no run_failed.
    const session = env.repo.get(id);
    expect(session.status).toBe("idle");
    expect(session.limited).toMatchObject({
      turnId: last,
      error: { message: transient.message, kind: "transient" },
      resetsAt: null,
      choice: null,
    });
    expect(runFailed()).toEqual([]);
    expect(notice(id, last)).toBeUndefined();
    expect(limitedNotice(id, last)?.message).toMatch(
      /^Stopped after 3 automatic retries .* The session is Limited \(no reset time known\)\./,
    );
  });

  it("still fails a factory session the usual way when its retries run out", async () => {
    const s = env.addSession({ status: "running", startedBy: FACTORY_STARTER });
    agent(s.id, { type: "thread.started", thread: { id: T } });
    const id = s.id;
    const base = sent.length;
    for (let n = 1; n <= 3; n++) {
      failTurn(id, transient);
      await until(() => sent.length === base + n);
    }
    const last = failTurn(id, transient);
    await until(() => env.repo.get(id).status === "failed");
    expect(env.repo.get(id).limited ?? null).toBeNull();
    // The factory's run_failed is raised resolved (the factory handles it itself).
    expect(env.inbox.find(`inbox:${id}:${last}:failed`)).toMatchObject({
      kind: "run_failed",
      status: "resolved",
      notify: "factory",
      body: transient.message,
    });
    expect(notice(id, last)?.message).toBe("Stopped retrying after 3 automatic retries.");
  });

  it("waits for a usage limit to reset", async () => {
    settings = { ...settings, providers: { ...settings.providers, autoSwitchOnLimit: false } };
    const id = newSession();
    const resets = new Date(Date.now() + 300).toISOString();
    const turnId = failTurn(id, usage(resets));
    await wait(100);
    expect(sent).toHaveLength(0);
    expect(notice(id, turnId)?.message).toMatch(
      /^Usage limit reached\. CodeDen continues the session/,
    );
    await until(() => sent.length === 1);
    expect(sent[0]?.input.text).toBe(
      "Previous turn stopped (usage limit reached); continue where you left off.",
    );
  });

  it("is cancelled by a message from the user, or by Stop", async () => {
    retry.stop();
    retry = new AutoRetry({
      db: env.db.db,
      store: env.store,
      repo: env.repo,
      inbox: env.inbox,
      settings: () => settings,
      send: async (sessionId, input) => {
        sent.push({ sessionId, input });
      },
      delaysMs: [5_000],
    });
    retry.start();
    const a = newSession();
    const failedA = failTurn(a, transient);
    await until(() => retry.pending().includes(a));
    agent(a, { type: "turn.started", threadId: T, turnId: "user-turn" });
    expect(retry.pending()).not.toContain(a);
    expect(notice(a, failedA)?.message).toBe(
      "A new message was sent, so the automatic retry was cancelled.",
    );

    const b = newSession();
    failTurn(b, transient);
    await until(() => retry.pending().includes(b));
    env.repo.update(b, (s) => ({ ...s, status: "stopped" }));
    expect(retry.pending()).not.toContain(b);
    expect(sent).toHaveLength(0);
    expect(runFailed()).toEqual([]);
  });

  it("goes Limited at once when automatic retry is switched off", async () => {
    settings = { ...settings, sessions: { ...settings.sessions, autoRetry: false } };
    const id = newSession();
    const turnId = failTurn(id, transient);
    await until(() => env.repo.get(id).limited?.turnId === turnId);
    const session = env.repo.get(id);
    expect(session.status).toBe("idle");
    expect(session.limited?.error.message).toBe(transient.message);
    expect(runFailed()).toEqual([]);
    expect(sent).toHaveLength(0);
    expect(notice(id, turnId)).toBeUndefined();
    expect(limitedNotice(id, turnId)?.message).toMatch(/^Automatic retry is off/);
  });

  it("goes Limited with no reset time when a usage limit gives none", async () => {
    settings = { ...settings, providers: { ...settings.providers, autoSwitchOnLimit: false } };
    const id = newSession();
    const turnId = failTurn(id, { message: "limit hit", kind: "usage_limit" });
    await until(() => env.repo.get(id).limited?.turnId === turnId);
    expect(env.repo.get(id).limited?.resetsAt).toBeNull();
    expect(limitedNotice(id, turnId)?.message).toMatch(
      /^Usage limit reached and the provider gave no reset time/,
    );
    expect(runFailed()).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("picks pending retries up again after a restart", async () => {
    retry.stop();
    const id = newSession();
    failTurn(id, transient);
    await wait(20);
    expect(sent).toHaveLength(0);
    retry = make();
    retry.start();
    await until(() => sent.length === 1);
    expect(sent[0]?.sessionId).toBe(id);
  });
});
