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
  } = {},
) {
  let clock = now;
  const nowFn = opts.clock ?? (() => clock);
  let current = session({
    projectId: opts.projectId ?? null,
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
  let probeResult = opts.probeResult ?? true;
  const probe = vi.fn(async (target: { provider: string; model: string | null }) => {
    void target;
    return probeResult;
  });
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
    roles: { fallBack: vi.fn(async () => undefined) } as never,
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
            autoHealthSwitch: opts.healthSwitch ?? true,
            pm: {
              provider: "opencode",
              model: opts.defaultModel ?? "a",
              models: (opts.modelsInList ?? ["b"]).map((model) => ({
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
      handoff: vi.fn(async () => ({ sessionId: "s2" })),
      stopKeepingQueue: async () => [],
      stop: vi.fn(async () => current),
      restoreQueued: () => {},
    } as never,
    ready: async () => ["opencode"],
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
    setProbe: (v: boolean) => {
      probeResult = v;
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
