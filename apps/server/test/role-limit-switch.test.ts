import {
  MODEL_RETIRED_CODE,
  type ProviderInfo,
  type RawEventEnvelope,
  type Session,
  Settings,
  type UserInput,
} from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import { RoleLimitSwitch } from "../src/services/orchestration/role-limit-switch";
import type { StoredStartMeta } from "../src/services/sessions/repo";

const now = Date.parse("2026-12-13T12:00:00.000Z");
const later = (ms: number) => new Date(now + ms).toISOString();

const provider = (id: string, models: { id: string; efforts?: string[] }[]): ProviderInfo =>
  ({
    id,
    displayName: id,
    capabilities: { readOnly: true, reasoningEffort: true },
    models: models.map((m) => ({
      id: m.id,
      label: m.id,
      efforts: m.efforts ?? [],
      free: true,
    })),
  }) as unknown as ProviderInfo;

const session = (over: Partial<Session> = {}): Session =>
  ({
    id: "s1",
    role: "pm",
    projectId: null,
    provider: "opencode",
    model: "a",
    status: "failed",
    rootThreadId: "t1",
    ...over,
  }) as Session;

type Role = "orchestrator" | "pm" | "agent";

function env(
  opts: {
    providers?: ProviderInfo[];
    settings?: string[];
    clock?: () => number;
    role?: Role;
    ready?: string[];
    readyFn?: () => string[];
    stopFails?: boolean;
  } = {},
) {
  let current = session({ role: opts.role ?? "pm" });
  let meta: StoredStartMeta | null = null;
  const appended: Array<{ item?: { data?: Record<string, unknown> } }> = [];
  const inbox: unknown[] = [];
  const closed: unknown[] = [];
  const updates: { id: string; req: unknown }[] = [];
  const queued: unknown[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const fallBack = vi.fn(async () => undefined);
  const handoff = vi.fn(async () => ({ sessionId: "s2" }));
  const stop = vi.fn(async () => current);
  const role = opts.role ?? "pm";
  const switcher = new RoleLimitSwitch({
    store: { append: (events: typeof appended) => void appended.push(...events) } as never,
    repo: {
      find: (id: string) =>
        id === current.id ? { session: current, usage: null, startMeta: meta } : undefined,
      setStartMeta: (_id: string, change: (m: StoredStartMeta | null) => StoredStartMeta) => {
        meta = change(meta);
      },
      update: (_id: string, change: (s: Session) => Session) => {
        current = change(current);
        return current;
      },
      rootItems: () => [],
    } as never,
    roles: { fallBack } as never,
    inbox: {
      put: (item: unknown) => void inbox.push(item),
      list: () => [
        {
          id: "inbox:s1:failed",
          kind: "run_failed",
          status: "open",
          sessionId: "s1",
        },
      ],
      close: (item: { id: string }, status: string, resolution: unknown) =>
        closed.push({ id: item.id, status, resolution }),
    } as never,
    projects: { get: () => undefined } as never,
    settings: {
      get: () =>
        Settings.parse({
          providers: {
            [role]: {
              provider: "opencode",
              model: "a",
              models:
                role === "agent" && opts.settings === undefined
                  ? [{ provider: "codex", model: "gpt" }]
                  : (opts.settings ?? ["b"]).map((model) => ({ provider: "opencode", model })),
            },
          },
        }),
    } as never,
    runner: {
      providers: () =>
        opts.providers ?? [
          provider("opencode", [{ id: "a" }, { id: "b" }]),
          provider("codex", [{ id: "gpt" }]),
        ],
    },
    sessions: {
      update: async (id: string, req: Partial<Session>) => {
        updates.push({ id, req });
        current = { ...current, ...req } as Session;
        return current;
      },
      adoptQueued: (id: string, messages: unknown) => void queued.push({ id, messages }),
      handoff,
      stopKeepingQueue: async () => {
        if (opts.stopFails) throw new Error("runner would not stop it");
        return [];
      },
      stop,
      restoreQueued: () => {},
    } as never,
    ready: async () => opts.readyFn?.() ?? opts.ready ?? ["opencode", "codex"],
    timezone: () => "UTC",
    now: opts.clock ?? (() => now),
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length - 1;
    },
    clearTimer: () => {},
  });
  return {
    switcher,
    appended,
    inbox,
    closed,
    updates,
    queued,
    timers,
    fallBack,
    handoff,
    meta: () => meta,
    session: () => current,
    stop,
    setSession: (patch: Partial<Session>) => {
      current = { ...current, ...patch } as Session;
    },
  };
}

function failed(kind: "usage_limit" | "endpoint_unavailable" = "usage_limit"): RawEventEnvelope {
  return {
    type: "agent.turn.failed",
    sessionId: "s1",
    payload: {
      threadId: "t1",
      turnId: "u1",
      error:
        kind === "endpoint_unavailable"
          ? {
              code: "opencode_server_error",
              kind,
              message: "server_error: Upstream request failed: Endpoint is unavailable.",
              retryable: true,
            }
          : { kind, message: "limit", retryAt: later(60_000) },
    },
  } as unknown as RawEventEnvelope;
}

const input: UserInput = { text: "hello", attachments: [], from: "user" };
const settle = () => new Promise((r) => setTimeout(r, 0));
const notices = (e: ReturnType<typeof env>) =>
  e.appended.flatMap((event) =>
    (event as { payload?: { item?: { data?: Record<string, unknown> } } }).payload?.item?.data
      ? [(event as { payload: { item: { data: Record<string, unknown> } } }).payload.item.data]
      : [],
  );

describe("RoleLimitSwitch", () => {
  it("moves to the next model on the same provider in place and sends the message again", async () => {
    const e = env({ settings: ["b"] });
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([failed()]);
    await e.switcher.idle();
    expect(e.fallBack).not.toHaveBeenCalled();
    expect(e.updates).toEqual([{ id: "s1", req: { model: "b", effort: null } }]);
    expect(e.queued).toEqual([{ id: "s1", messages: [{ input, from: "user" }] }]);
    expect(e.meta()?.fallback?.limited["opencode::a"]).toBe(later(60_000));
    expect(e.appended.length).toBe(1);
    expect(e.inbox.length).toBe(0);
  });

  it("does nothing for a sign-in error", async () => {
    const e = env();
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([
      {
        type: "agent.turn.failed",
        sessionId: "s1",
        payload: { threadId: "t1", turnId: "u1", error: { kind: "auth", message: "sign in" } },
      } as unknown as RawEventEnvelope,
    ]);
    await e.switcher.idle();
    expect(e.updates).toEqual([]);
    expect(e.queued).toEqual([]);
  });

  it("queues the message when every model is limited, and tries again at the reset", async () => {
    let clock = now;
    const e = env({
      clock: () => clock,
      settings: ["b"],
      providers: [provider("opencode", [{ id: "a" }, { id: "b" }])],
    });
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([failed()]);
    await e.switcher.idle();
    // a is limited: the switch went to b.
    expect(e.updates.length).toBe(1);
    // b fails as well: every model is limited, so it waits.
    e.switcher.onEvents([failed()]);
    await e.switcher.idle();
    expect(e.timers.length).toBe(1);
    expect(e.timers[0]?.ms).toBe(60_000);
    // At a's reset, a is tried again and the message sent there.
    clock = now + 60_001;
    const before = e.queued.length;
    e.timers[0]?.fn();
    await settle();
    expect(e.updates.at(-1)).toEqual({ id: "s1", req: { model: "a", effort: null } });
    expect(e.queued.length).toBe(before + 1);
  });

  it("retries a dead endpoint only twice, with visible bounded notices, then switches model", async () => {
    const e = env({ settings: ["b"] });
    e.switcher.sending(session(), input, "user");
    for (let attempt = 1; attempt <= 2; attempt++) {
      e.switcher.onEvents([failed("endpoint_unavailable")]);
      await e.switcher.idle();
      expect(e.updates).toEqual([]);
      expect(notices(e).at(-1)).toMatchObject({
        reason: "endpoint_retry",
        from: "opencode",
        fromModel: "a",
        attempt,
        maxAttempts: 2,
      });
      expect(e.timers).toHaveLength(attempt);
      // The notice names the failed model by its full id.
      const message = (e.appended.at(-1) as { payload?: { item?: { message?: string } } })?.payload
        ?.item?.message;
      expect(message).toContain("opencode/a");
      e.timers.at(-1)?.fn();
      await settle();
    }
    // A third failure switches: no third retry, no infinite loop on the dead model.
    e.switcher.onEvents([failed("endpoint_unavailable")]);
    await e.switcher.idle();
    expect(e.timers).toHaveLength(2);
    expect(e.updates).toEqual([{ id: "s1", req: { model: "b", effort: null } }]);
    expect(notices(e).at(-1)).toMatchObject({
      reason: "endpoint_unavailable",
      from: "opencode",
      fromModel: "a",
      to: "opencode",
      toModel: "b",
      attempt: 2,
      maxAttempts: 2,
    });
  });

  const retired = () => {
    const event = failed("endpoint_unavailable") as unknown as {
      payload: { error: { code: string; message: string } };
    };
    event.payload.error.code = MODEL_RETIRED_CODE;
    event.payload.error.message = "Model a has been deprecated. Use b instead.";
    return event as unknown as RawEventEnvelope;
  };

  it("leaves a retired model on the first failure, without retrying it", async () => {
    const e = env({ settings: ["b"] });
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([retired()]);
    await e.switcher.idle();
    expect(e.timers).toHaveLength(0);
    expect(e.updates).toEqual([{ id: "s1", req: { model: "b", effort: null } }]);
    expect(e.queued).toEqual([{ id: "s1", messages: [{ input, from: "user" }] }]);
    // Skipped for a day, and never "reset" back onto it.
    expect(e.meta()?.fallback).toMatchObject({
      until: null,
      limited: { "opencode::a": later(24 * 60 * 60_000) },
    });
    expect(notices(e)).toEqual([
      {
        reason: "model_retired",
        from: "opencode",
        fromModel: "a",
        to: "opencode",
        toModel: "b",
        retryAt: null,
      },
    ]);
  });

  it("says why when a retired model hands an agent to another provider", async () => {
    const e = env({
      role: "agent",
      providers: [provider("opencode", [{ id: "a" }]), provider("codex", [{ id: "gpt" }])],
    });
    e.switcher.sending(session({ role: "agent" }), input, "user");
    e.switcher.onEvents([retired()]);
    await e.switcher.idle();
    expect(e.handoff).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        provider: "codex",
        note: expect.stringContaining("was retired by its service"),
      }),
    );
    expect(notices(e).at(-1)).toMatchObject({ reason: "model_retired", to: "codex" });
  });

  it("hands an agent session to another provider when its model's endpoint stays down", async () => {
    const s = session({ role: "agent", projectId: "p1" });
    const e = env({
      role: "agent",
      providers: [provider("opencode", [{ id: "a" }]), provider("codex", [{ id: "gpt" }])],
    });
    e.switcher.sending(s, input, "user");
    for (let attempt = 1; attempt <= 3; attempt++) {
      e.switcher.onEvents([failed("endpoint_unavailable")]);
      await e.switcher.idle();
      if (attempt <= 2) {
        e.timers.at(-1)?.fn();
        e.switcher.onEvents([
          {
            type: "agent.turn.started",
            sessionId: "s1",
            payload: { threadId: "t1", turnId: `u${attempt}` },
          } as unknown as RawEventEnvelope,
        ]);
      }
    }
    await e.switcher.idle();
    expect(e.handoff).toHaveBeenCalledOnce();
    expect(e.handoff).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ provider: "codex", model: "gpt" }),
    );
    expect(e.session().archivedAt).toBeTruthy();
    // The archived source's failed run is dismissed, so its Retry can't revive it.
    expect(e.closed).toEqual([
      {
        id: "inbox:s1:failed",
        status: "dismissed",
        resolution: { reason: "moved to another provider" },
      },
    ]);
    expect(e.queued.at(-1)).toEqual({ id: "s2", messages: [{ input, from: "user" }] });
    expect(notices(e).at(-1)).toMatchObject({
      reason: "endpoint_unavailable",
      from: "opencode",
      fromModel: "a",
      to: "codex",
      toModel: "gpt",
    });
  });

  it("keeps the endpoint reason when the waiting retry later hands the agent off", async () => {
    const s = session({ role: "agent", projectId: "p1" });
    let readyList = ["opencode"];
    const e = env({
      role: "agent",
      readyFn: () => readyList,
      providers: [provider("opencode", [{ id: "a" }]), provider("codex", [{ id: "gpt" }])],
    });
    e.switcher.sending(s, input, "user");
    for (let attempt = 1; attempt <= 3; attempt++) {
      e.switcher.onEvents([failed("endpoint_unavailable")]);
      await e.switcher.idle();
      if (attempt <= 2) {
        e.timers.at(-1)?.fn();
        e.switcher.onEvents([
          {
            type: "agent.turn.started",
            sessionId: "s1",
            payload: { threadId: "t1", turnId: `u${attempt}` },
          } as unknown as RawEventEnvelope,
        ]);
      }
    }
    // Codex wasn't ready: the work waits, with the endpoint reason kept.
    expect(e.handoff).not.toHaveBeenCalled();
    readyList = ["opencode", "codex"];
    e.timers.at(-1)?.fn();
    await settle();
    await e.switcher.idle();
    expect(e.handoff).toHaveBeenCalledOnce();
    expect(e.handoff).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        provider: "codex",
        model: "gpt",
        note: expect.stringContaining("unavailable endpoint"),
      }),
    );
    expect(notices(e).at(-1)).toMatchObject({ reason: "endpoint_unavailable", to: "codex" });
  });

  it("does not re-queue a dead-endpoint retry after the session was stopped", async () => {
    const e = env({ settings: ["b"] });
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([failed("endpoint_unavailable")]);
    await e.switcher.idle();
    expect(e.timers).toHaveLength(1);
    e.setSession({ status: "stopped" });
    e.timers[0]?.fn();
    await settle();
    expect(e.queued).toEqual([]);
  });

  it("retries the current model again once its back-off expires (single-model list)", async () => {
    let clock = now;
    const e = env({
      clock: () => clock,
      settings: [],
      providers: [provider("opencode", [{ id: "a" }])],
    });
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([failed()]);
    await e.switcher.idle();
    expect(e.timers).toHaveLength(1);
    clock = now + 60_001;
    e.timers[0]?.fn();
    await settle();
    await e.switcher.idle();
    expect(e.updates).toEqual([{ id: "s1", req: { model: "a", effort: null } }]);
    expect(e.queued).toEqual([{ id: "s1", messages: [{ input, from: "user" }] }]);
  });

  it("stops the successor and keeps the source when retiring it after a handoff fails", async () => {
    const s = session({ role: "agent", projectId: "p1" });
    const e = env({
      role: "agent",
      stopFails: true,
      providers: [provider("opencode", [{ id: "a" }]), provider("codex", [{ id: "gpt" }])],
    });
    e.switcher.sending(s, input, "user");
    for (let attempt = 1; attempt <= 3; attempt++) {
      e.switcher.onEvents([failed("endpoint_unavailable")]);
      await e.switcher.idle();
      if (attempt <= 2) {
        e.timers.at(-1)?.fn();
        e.switcher.onEvents([
          {
            type: "agent.turn.started",
            sessionId: "s1",
            payload: { threadId: "t1", turnId: `u${attempt}` },
          } as unknown as RawEventEnvelope,
        ]);
      }
    }
    await e.switcher.idle();
    expect(e.handoff).toHaveBeenCalledOnce();
    expect(e.stop).toHaveBeenCalledWith("s2");
    expect(e.session().archivedAt).toBeFalsy();
    expect(e.queued.map((q) => (q as { id: string }).id)).not.toContain("s2");
  });

  it("never switches on a transient failure (no retry storm on a passing error)", async () => {
    const e = env();
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([
      {
        type: "agent.turn.failed",
        sessionId: "s1",
        payload: { threadId: "t1", turnId: "u1", error: { kind: "transient", message: "busy" } },
      } as unknown as RawEventEnvelope,
    ]);
    await e.switcher.idle();
    expect(e.updates).toEqual([]);
    expect(e.timers).toEqual([]);
    expect(e.appended).toEqual([]);
  });
});
