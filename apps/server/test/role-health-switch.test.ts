import {
  type ProviderInfo,
  type RawEventEnvelope,
  type Session,
  Settings,
  type UserInput,
} from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  HEALTH_BASE_COOLDOWN_MS,
  HEALTH_DWELL_MS,
  HEALTH_MAX_COOLDOWN_MS,
  ModelHealth,
  type ModelHealthRecord,
} from "../src/services/orchestration/model-health";
import { RoleLimitSwitch } from "../src/services/orchestration/role-limit-switch";
import type { StoredStartMeta } from "../src/services/sessions/repo";

/**
 * Automatic model health (#80) on the #52 switcher: a higher model fails and the work moves
 * down; once its cooldown expires a cheap probe (here scripted) answers and the work moves
 * back up at a turn boundary — never past the data policy, the dwell, or switch storms.
 */
const now = Date.parse("2026-12-13T12:00:00.000Z");
const later = (ms: number) => new Date(now + ms).toISOString();

const provider = (id: string, models: { id: string; training?: string }[]): ProviderInfo =>
  ({
    id,
    displayName: id,
    capabilities: { readOnly: true, reasoningEffort: true, healthProbe: "catalog" },
    models: models.map((m) => ({
      id: m.id,
      label: m.id,
      efforts: [],
      free: true,
      dataPolicy: {
        training: m.training ?? "unknown",
        retention: "unknown",
        source: null,
        checkedAt: null,
      },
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

function env(
  opts: {
    clock?: () => number;
    probeResult?: boolean;
    healthSwitch?: boolean;
    project?: {
      id: string;
      name: string;
      blockTrainingModels: boolean;
      path: string;
      defaultProvider: string | null;
    } | null;
    projectId?: string;
    defaultModel?: string;
    modelsInList?: string[];
    providers?: ProviderInfo[];
    meta?: StoredStartMeta | null;
    startModel?: string;
    startProvider?: string;
    probeByProvider?: Record<string, boolean | undefined>;
    role?: "pm" | "agent";
    defaultProvider?: string;
    modelList?: { provider: string; model: string }[];
    ready?: string[];
  } = {},
) {
  let clock = now;
  const nowFn = opts.clock ?? (() => clock);
  let healthSwitchFlag = opts.healthSwitch ?? true;
  let current = session({
    role: opts.role ?? "pm",
    projectId: opts.projectId ?? null,
    provider: (opts.startProvider ?? "opencode") as Session["provider"],
    model: opts.startModel ?? "a",
  });
  let meta: StoredStartMeta | null = opts.meta ?? null;
  const appended: Array<{
    payload?: { item?: { data?: Record<string, unknown>; message?: string } };
  }> = [];
  const updates: { id: string; req: unknown }[] = [];
  const queued: unknown[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const rows = new Map<string, ModelHealthRecord>();
  const health = new ModelHealth({
    now: nowFn,
    store: {
      all: () => [...rows.values()],
      put: (record) => void rows.set(`${record.provider}::${record.model ?? ""}`, record),
    },
  });
  let probeResult: boolean | undefined = "probeResult" in opts ? opts.probeResult : true;
  const probe = vi.fn(async (target: { provider: string; model: string | null }) => {
    if (opts.probeByProvider && target.provider in opts.probeByProvider)
      return opts.probeByProvider[target.provider];
    return probeResult;
  });
  const fallBack = vi.fn(async () => ({ id: "s3" }) as Session);
  const handoff = vi.fn(async () => ({ sessionId: "s2" }));
  const switcher = new RoleLimitSwitch({
    store: { append: (events: unknown) => void appended.push(...(events as never[])) } as never,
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
      list: () => [current],
      rootTurnIds: () => ["u1"],
    } as never,
    roles: { fallBack } as never,
    inbox: { put: () => {}, list: () => [], close: () => {} } as never,
    projects: {
      get: () => {
        if (!opts.project) throw new Error("no project");
        return opts.project;
      },
    } as never,
    settings: {
      get: () =>
        Settings.parse({
          providers: {
            autoHealthSwitch: healthSwitchFlag,
            [opts.role ?? "pm"]: {
              provider: opts.defaultProvider ?? "opencode",
              model: opts.defaultModel ?? "a",
              models:
                opts.modelList ??
                (opts.modelsInList ?? ["b"]).map((model) => ({
                  provider: "opencode",
                  model,
                })),
            },
          },
        }),
    } as never,
    runner: {
      providers: () => opts.providers ?? [provider("opencode", [{ id: "a" }, { id: "b" }])],
    },
    sessions: {
      update: async (id: string, req: Partial<Session>) => {
        updates.push({ id, req });
        current = { ...current, ...req } as Session;
        return current;
      },
      adoptQueued: (id: string, messages: unknown) => void queued.push({ id, messages }),
      handoff,
      stopKeepingQueue: async () => [],
      stop: vi.fn(async () => current),
      restoreQueued: () => {},
    } as never,
    ready: async () =>
      opts.ready ?? (opts.providers ? opts.providers.map((p) => p.id) : ["opencode"]),
    timezone: () => "UTC",
    now: nowFn,
    health,
    probe,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length - 1;
    },
    clearTimer: () => {},
  });
  return {
    switcher,
    health,
    probe,
    fallBack,
    handoff,
    rows,
    appended,
    updates,
    queued,
    timers,
    meta: () => meta,
    session: () => current,
    setClock: (ms: number) => {
      clock = ms;
    },
    setProbe: (v: boolean | undefined) => {
      probeResult = v;
    },
    setHealthSwitch: (v: boolean) => {
      healthSwitchFlag = v;
    },
    setSession: (patch: Partial<Session>) => {
      current = { ...current, ...patch } as Session;
    },
    fireProbeTick: async () => {
      timers.at(-1)?.fn();
      await switcher.idle();
    },
  };
}

const input: UserInput = { text: "hello", attachments: [], from: "user" };

function failed(error: Record<string, unknown>): RawEventEnvelope {
  return {
    type: "agent.turn.failed",
    sessionId: "s1",
    payload: { threadId: "t1", turnId: "u1", error },
  } as unknown as RawEventEnvelope;
}

const usageLimit = () => failed({ kind: "usage_limit", message: "limit", retryAt: later(60_000) });

const notices = (e: ReturnType<typeof env>) =>
  e.appended.flatMap((event) => (event.payload?.item?.data ? [event.payload.item.data] : []));

const completed = (turnId = "u9"): RawEventEnvelope =>
  ({
    type: "agent.turn.completed",
    sessionId: "s1",
    payload: { threadId: "t1", turnId },
  }) as unknown as RawEventEnvelope;

describe("automatic model health switching (#80)", () => {
  it("(a)+(b) benches a failed high model, switches down, then probes and switches back up", async () => {
    const e = env();
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([usageLimit()]);
    await e.switcher.idle();

    // Down: in place on the same provider, message sent again, global bench persisted.
    expect(e.updates).toEqual([{ id: "s1", req: { model: "b", effort: null } }]);
    expect(e.queued).toEqual([{ id: "s1", messages: [{ input, from: "user" }] }]);
    const benched = e.health.get({ provider: "opencode", model: "a" });
    expect(benched?.state).toBe("benched");
    expect(benched?.benchedUntil).toBe(later(HEALTH_BASE_COOLDOWN_MS));
    expect(e.rows.get("opencode::a")?.state).toBe("benched");

    // Cooldown and dwell both past: one probe, then straight back up with a recorded reason.
    e.setClock(now + HEALTH_DWELL_MS + HEALTH_BASE_COOLDOWN_MS);
    await e.fireProbeTick();
    expect(e.probe).toHaveBeenCalledTimes(1);
    expect(e.probe).toHaveBeenCalledWith({ provider: "opencode", model: "a" });
    expect(e.updates.at(-1)).toEqual({ id: "s1", req: { model: "a", effort: null } });
    expect(notices(e).at(-1)).toMatchObject({
      reason: "health_recovered",
      from: "opencode",
      fromModel: "b",
      to: "opencode",
      toModel: "a",
    });
    // No message is resent for a switch-up: there is no failed turn behind it.
    expect(e.queued).toHaveLength(1);
    expect(e.meta()?.fallback ?? null).toBeNull();
  });

  it("does not switch up before the minimum dwell, even when the probe already answered", async () => {
    const e = env();
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([usageLimit()]);
    await e.switcher.idle();
    expect(e.updates).toHaveLength(1);

    // Cooldown past (2 min) but dwell (5 min) not: probe answers, no switch yet.
    e.setClock(now + HEALTH_BASE_COOLDOWN_MS + 60_000);
    await e.fireProbeTick();
    expect(e.probe).toHaveBeenCalledTimes(1);
    expect(e.updates).toHaveLength(1);

    // At the next turn boundary after the dwell, the switch happens.
    e.setClock(now + HEALTH_DWELL_MS + 60_000);
    e.setSession({ status: "idle" });
    e.switcher.onEvents([completed()]);
    await e.switcher.idle();
    expect(e.updates.at(-1)).toEqual({ id: "s1", req: { model: "a", effort: null } });
    expect(notices(e).at(-1)).toMatchObject({ reason: "health_recovered", toModel: "a" });
  });

  it("(c) repeated probe failures stay bounded: cooldowns grow, capped, and no flap", async () => {
    const e = env({ probeResult: false });
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([usageLimit()]);
    await e.switcher.idle();
    expect(e.updates).toHaveLength(1); // the one down-switch

    let clock = now + HEALTH_BASE_COOLDOWN_MS;
    e.setClock(clock);
    await e.fireProbeTick();
    expect(e.probe).toHaveBeenCalledTimes(1);
    const afterFirst = e.health.get({ provider: "opencode", model: "a" });
    expect(afterFirst?.state).toBe("benched");
    expect(Date.parse(afterFirst?.benchedUntil ?? "")).toBe(clock + HEALTH_BASE_COOLDOWN_MS * 2);

    // Firing ticks again before the new bench expires probes nothing.
    await e.fireProbeTick();
    await e.fireProbeTick();
    expect(e.probe).toHaveBeenCalledTimes(1);

    clock = Date.parse(afterFirst?.benchedUntil ?? "");
    e.setClock(clock);
    await e.fireProbeTick();
    expect(e.probe).toHaveBeenCalledTimes(2);
    const afterSecond = e.health.get({ provider: "opencode", model: "a" });
    expect(Date.parse(afterSecond?.benchedUntil ?? "")).toBe(clock + HEALTH_BASE_COOLDOWN_MS * 4);

    // Many failures later the bench is capped and the session never flapped.
    for (let i = 0; i < 6; i++) {
      clock = Date.parse(e.health.get({ provider: "opencode", model: "a" })?.benchedUntil ?? "");
      e.setClock(clock);
      await e.fireProbeTick();
    }
    const last = e.health.get({ provider: "opencode", model: "a" });
    expect(Date.parse(last?.benchedUntil ?? "") - clock).toBeLessThanOrEqual(
      HEALTH_MAX_COOLDOWN_MS,
    );
    expect(e.updates).toHaveLength(1);
    expect(e.session().model).toBe("b");
  });

  it("(d) a private project never switches up to a may-train model, even probe-recovered", async () => {
    const e = env({
      startModel: "b",
      defaultModel: "pub",
      modelsInList: ["a", "b"],
      providers: [
        provider("opencode", [{ id: "pub", training: "may-train" }, { id: "a" }, { id: "b" }]),
      ],
      projectId: "p1",
      project: {
        id: "p1",
        name: "Private",
        blockTrainingModels: true,
        path: "C:/tmp/private-project",
        defaultProvider: null,
      },
      meta: {
        workspaceMode: "repo_root",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
        modelSince: later(-10 * 60_000),
      },
    });
    // Both higher models were benched and have since answered a probe.
    for (const model of ["pub", "a"]) {
      e.health.recordFailure(
        { provider: "opencode", model },
        { bench: true, reason: "usage limit" },
      );
      e.health.recordProbe({ provider: "opencode", model }, true);
    }
    e.setSession({ status: "idle" });
    e.switcher.onEvents([completed()]);
    await e.switcher.idle();
    // Up to `a` (allowed), never to the may-train `pub` above it.
    expect(e.updates).toEqual([{ id: "s1", req: { model: "a", effort: null } }]);
    expect(notices(e).at(-1)).toMatchObject({ reason: "health_recovered", toModel: "a" });
  });

  it("setting off disables probing and switching up (the down-switch still applies)", async () => {
    const e = env({ healthSwitch: false });
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([usageLimit()]);
    await e.switcher.idle();
    expect(e.updates).toEqual([{ id: "s1", req: { model: "b", effort: null } }]);
    expect(e.timers).toEqual([]); // no probe loop was ever scheduled

    e.setClock(now + HEALTH_DWELL_MS + HEALTH_BASE_COOLDOWN_MS);
    // Even a probe orchestrated by hand records, but the switcher never switches up.
    e.health.recordProbe({ provider: "opencode", model: "a" }, true);
    e.setSession({ status: "idle" });
    e.switcher.onEvents([completed()]);
    await e.switcher.idle();
    expect(e.probe).not.toHaveBeenCalled();
    expect(e.updates).toHaveLength(1);
    expect(e.session().model).toBe("b");
  });

  it("a transient failure (or a turn-limit wait, which never fails a turn) is not ill health", async () => {
    const e = env();
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([
      failed({ kind: "transient", message: "busy" }),
      failed({ kind: "auth", message: "sign in" }),
    ]);
    await e.switcher.idle();
    expect(e.health.get({ provider: "opencode", model: "a" })).toBeUndefined();
    expect(e.updates).toEqual([]);
    expect(e.timers).toEqual([]);
  });

  it("agent cross-provider switch-up never resends the last completed message (#112 blocking)", async () => {
    const e = env({
      role: "agent",
      startProvider: "opencode",
      startModel: "b",
      defaultProvider: "p2",
      defaultModel: "a",
      modelList: [{ provider: "opencode", model: "b" }],
      providers: [provider("opencode", [{ id: "b" }]), provider("p2", [{ id: "a" }])],
      meta: {
        workspaceMode: "repo_root",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
        modelSince: later(-10 * 60_000),
      },
    });
    // p2/a was benched, then answered a probe: recovered and above the current model.
    e.health.recordFailure(
      { provider: "p2", model: "a" },
      { bench: true, reason: "endpoint unavailable" },
    );
    e.health.recordProbe({ provider: "p2", model: "a" }, true);
    // The reviewer's scenario: a message was sent and its turn completed ("hello").
    e.switcher.sending(e.session(), input, "user");
    e.setSession({ status: "idle" });
    e.switcher.onEvents([completed()]);
    await e.switcher.idle();

    expect(e.handoff).toHaveBeenCalledOnce();
    expect(e.handoff).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ provider: "p2", model: "a" }),
    );
    // Exactly zero resend: the successor gets no messages at all (its queue was empty).
    expect(e.queued.filter((q) => (q as { id: string }).id === "s2")).toEqual([
      { id: "s2", messages: [] },
    ]);
    expect(notices(e).at(-1)).toMatchObject({
      reason: "health_recovered",
      from: "opencode",
      fromModel: "b",
      to: "p2",
      toModel: "a",
    });
    // The chat line names full provider/model ids, as #52 requires.
    const message = e.appended.at(-1)?.payload?.item?.message ?? "";
    expect(message).toContain("opencode/b");
    expect(message).toContain("p2/a");
  });

  it("agent cross-provider switch-up sends a genuinely pending (waiting) message exactly once", async () => {
    const e = env({
      role: "agent",
      startProvider: "opencode",
      startModel: "b",
      defaultProvider: "p2",
      defaultModel: "a",
      modelList: [{ provider: "opencode", model: "b" }],
      providers: [provider("opencode", [{ id: "b" }]), provider("p2", [{ id: "a" }])],
      meta: {
        workspaceMode: "repo_root",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
        modelSince: later(-10 * 60_000),
      },
    });
    // p2/a benched: b's usage-limit failure has nowhere to go, so the message waits.
    e.health.recordFailure(
      { provider: "p2", model: "a" },
      { bench: true, reason: "endpoint unavailable" },
    );
    e.switcher.sending(e.session(), input, "user");
    e.switcher.onEvents([usageLimit()]);
    await e.switcher.idle();
    expect(e.handoff).not.toHaveBeenCalled();

    // p2/a recovers (probe at a later clock): the waiting message rides the switch up, once.
    e.setClock(now + 10 * 60_000);
    e.health.recordProbe({ provider: "p2", model: "a" }, true);
    e.switcher.onEvents([completed("u10")]);
    await e.switcher.idle();

    expect(e.handoff).toHaveBeenCalledOnce();
    expect(e.queued.filter((q) => (q as { id: string }).id === "s2")).toEqual([
      { id: "s2", messages: [{ input, from: "user" }] },
    ]);
  });

  it("role cross-provider switch-up passes no stale completed message as `first`", async () => {
    const e = env({
      role: "pm",
      startProvider: "opencode",
      startModel: "b",
      defaultProvider: "p2",
      defaultModel: "a",
      modelList: [{ provider: "opencode", model: "b" }],
      providers: [provider("opencode", [{ id: "b" }]), provider("p2", [{ id: "a" }])],
      meta: {
        workspaceMode: "repo_root",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
        modelSince: later(-10 * 60_000),
      },
    });
    e.health.recordFailure(
      { provider: "p2", model: "a" },
      { bench: true, reason: "endpoint unavailable" },
    );
    e.health.recordProbe({ provider: "p2", model: "a" }, true);
    e.switcher.sending(e.session(), input, "user");
    e.setSession({ status: "idle" });
    e.switcher.onEvents([completed()]);
    await e.switcher.idle();
    expect(e.fallBack).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      expect.objectContaining({ provider: "p2", model: "a", why: "health", first: undefined }),
    );
    expect(e.updates).toEqual([]);
  });

  it("a stale good probe does not promote after a later failure; a newer good probe does", async () => {
    const e = env({
      startModel: "b",
      meta: {
        workspaceMode: "repo_root",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
        modelSince: later(-10 * 60_000),
      },
    });
    e.setSession({ status: "idle" });
    // Good probe, then the model fails again (suspect): promotion evidence is revoked.
    e.health.recordProbe({ provider: "opencode", model: "a" }, true);
    e.setClock(now + 60_000);
    e.health.recordFailure(
      { provider: "opencode", model: "a" },
      { bench: false, reason: "endpoint unavailable" },
    );
    e.switcher.onEvents([completed()]);
    await e.switcher.idle();
    expect(e.updates).toEqual([]);

    // A newer good probe (after the failure) promotes again, dwell already satisfied.
    e.setClock(now + 120_000);
    e.health.recordProbe({ provider: "opencode", model: "a" }, true);
    e.switcher.onEvents([completed("u10")]);
    await e.switcher.idle();
    expect(e.updates).toEqual([{ id: "s1", req: { model: "a", effort: null } }]);
  });

  it("the probe loop resumes when autoHealthSwitch is turned back on", async () => {
    const e = env({ healthSwitch: false });
    e.switcher.startHealth();
    e.health.recordFailure(
      { provider: "opencode", model: "a" },
      { bench: true, reason: "endpoint unavailable" },
    );
    e.setClock(now + HEALTH_BASE_COOLDOWN_MS + 60_000);
    await e.fireProbeTick();
    expect(e.probe).not.toHaveBeenCalled();

    e.setHealthSwitch(true);
    await e.fireProbeTick();
    expect(e.probe).toHaveBeenCalledTimes(1);
    expect(e.health.get({ provider: "opencode", model: "a" })?.lastProbeOk).toBe(true);
  });

  it("an unprobeable provider (probe resolves undefined) records nothing", async () => {
    const e = env({ probeResult: undefined });
    e.switcher.startHealth();
    e.health.recordFailure(
      { provider: "opencode", model: "a" },
      { bench: true, reason: "endpoint unavailable" },
    );
    const before = e.health.get({ provider: "opencode", model: "a" });
    e.setClock(now + HEALTH_BASE_COOLDOWN_MS + 60_000);
    await e.fireProbeTick();
    expect(e.probe).toHaveBeenCalledTimes(1);
    // Bench neither extended nor cleared by a non-attempt.
    expect(e.health.get({ provider: "opencode", model: "a" })).toMatchObject({
      state: "benched",
      benchedUntil: before?.benchedUntil,
      lastProbeAt: null,
      lastProbeOk: null,
    });
  });

  it("unprobeable benches do not starve the probe budget: the 4th target is probed the same tick", async () => {
    const e = env({
      probeByProvider: { u1: undefined, u2: undefined, u3: undefined, good: true },
    });
    e.switcher.startHealth();
    for (const provider of ["u1", "u2", "u3", "good"]) {
      e.health.recordFailure(
        { provider, model: "m" },
        { bench: true, reason: "endpoint unavailable" },
      );
    }
    e.setClock(now + HEALTH_BASE_COOLDOWN_MS + 60_000);
    await e.fireProbeTick();
    // All four were considered this tick; the probeable 4th was actually probed and recorded.
    expect(e.probe.mock.calls.map((c) => c[0].provider)).toEqual(["u1", "u2", "u3", "good"]);
    expect(e.health.get({ provider: "good", model: "m" })?.lastProbeOk).toBe(true);
    for (const provider of ["u1", "u2", "u3"]) {
      expect(e.health.get({ provider, model: "m" })).toMatchObject({
        state: "benched",
        lastProbeAt: null,
        lastProbeOk: null,
      });
    }
  });

  it("the probe budget still caps recorded probes at three per tick", async () => {
    const e = env();
    e.switcher.startHealth();
    for (const provider of ["p1", "p2", "p3", "p4", "p5"]) {
      e.health.recordFailure(
        { provider, model: "m" },
        { bench: true, reason: "endpoint unavailable" },
      );
    }
    e.setClock(now + HEALTH_BASE_COOLDOWN_MS + 60_000);
    await e.fireProbeTick();
    expect(e.probe.mock.calls.map((c) => c[0].provider)).toEqual(["p1", "p2", "p3"]);
    expect(e.health.get({ provider: "p4", model: "m" })?.lastProbeAt).toBeNull();
  });

  it("a person's own model change restarts the switch-up dwell", async () => {
    const e = env({
      startModel: "b",
      meta: {
        workspaceMode: "repo_root",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
        modelSince: later(-10 * 60_000),
      },
    });
    e.setSession({ status: "idle" });
    e.health.recordProbe({ provider: "opencode", model: "a" }, true);
    const updated = (model: string): RawEventEnvelope =>
      ({
        type: "session.updated",
        sessionId: "s1",
        payload: { session: { ...e.session(), model, status: "idle" } },
      }) as unknown as RawEventEnvelope;
    // Seen on `a`, then the person deliberately chooses the lower `b`: dwell restarts now.
    e.switcher.onEvents([updated("a")]);
    e.switcher.onEvents([updated("b")]);
    expect(e.meta()?.modelSince).toBe(later(0));

    e.switcher.onEvents([completed()]);
    await e.switcher.idle();
    expect(e.updates).toEqual([]);

    e.setClock(now + HEALTH_DWELL_MS + 60_000);
    e.switcher.onEvents([completed("u10")]);
    await e.switcher.idle();
    expect(e.updates).toEqual([{ id: "s1", req: { model: "a", effort: null } }]);
  });

  it("a bench survives into a fresh registry (restart) with its end intact", async () => {
    const e = env();
    e.switcher.sending(session(), input, "user");
    e.switcher.onEvents([usageLimit()]);
    await e.switcher.idle();
    const rows = [...e.rows.values()];
    const restarted = new ModelHealth({
      now: () => now + 30_000,
      store: { all: () => rows, put: () => {} },
    });
    expect(restarted.get({ provider: "opencode", model: "a" })?.benchedUntil).toBe(
      later(HEALTH_BASE_COOLDOWN_MS),
    );
    expect(restarted.isBenched({ provider: "opencode", model: "a" }, now + 30_000)).toBe(true);
  });
});
