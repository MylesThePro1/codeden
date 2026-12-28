import { nextFreeModel, type ProviderInfo, Settings, withTurnedOff } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseAgent } from "../src/services/factory/agent-choice";
import { pickTarget } from "../src/services/orchestration/role-fallback";
import {
  assertFreeModel,
  freeSessionTarget,
  resolveFreeModelList,
} from "../src/services/providers/model-choice";
import { ProviderUtilityService } from "../src/services/utility";
import { createMemoryEnv, fakeProviderInfo, type MemoryEnv } from "./support/memory-env";

/**
 * The owner's free-models-only directive, one case per path a model can be selected on: a new
 * session, a helper (utility one-shot), a retry and a fallback, an automation, a resumed
 * session, a saved default and the factory. Every case carries a paid model as the ask and
 * proves the next FREE model runs instead (or the ask is refused), never the paid one.
 */

const policy = {
  training: "unknown",
  retention: "unknown",
  source: null,
  checkedAt: null,
} as const;

/** A provider whose default is paid, with two free models after it. */
const catalog = (id = "fake"): ProviderInfo =>
  fakeProviderInfo(id, [
    {
      id: "paid-1",
      label: "Paid 1",
      efforts: [],
      isDefault: true,
      free: false,
      dataPolicy: policy,
    },
    { id: "free-1", label: "Free 1", efforts: [], free: true, dataPolicy: policy },
    { id: "free-2", label: "Free 2", efforts: [], free: true, dataPolicy: policy },
  ]);

let env: MemoryEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

describe("free-models-only enforcement", () => {
  it("new session: a paid ask is kept on the record, then the start runs the next free model", async () => {
    env = createMemoryEnv();
    env.providers = [catalog()];
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "new: free check",
      provider: "fake",
      model: "paid-1",
      workspace: { mode: "repo_root" },
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
    // What was asked stays on the record; the launcher resolves it at start, never silently.
    expect(env.repo.find(res.sessionId)?.session.model).toBe("paid-1");
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(res.sessionId)?.session.model).toBe("free-1");
    expect(env.sessions.detail(res.sessionId).startMeta?.modelFallback).toMatchObject({
      from: { provider: "fake", model: "paid-1" },
      to: { provider: "fake", model: "free-1" },
    });
  });

  it("automation: the automation's start goes through the same allowlist", async () => {
    env = createMemoryEnv();
    env.providers = [catalog()];
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "automation", id: "automation:audit" },
      purpose: "automation: audit",
      workKey: "automation:audit",
      provider: "fake",
      model: "paid-1",
      workspace: { mode: "repo_root" },
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
    expect(env.repo.find(res.sessionId)?.session.model).toBe("paid-1");
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(res.sessionId)?.session.model).toBe("free-1");
  });

  it("subagent session: a delegate child start is held to it too", async () => {
    env = createMemoryEnv();
    env.providers = [catalog()];
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "agent", id: "parent-1" },
      parentSessionId: "parent-1",
      purpose: "delegate: check",
      provider: "fake",
      model: "paid-1",
      workspace: { mode: "repo_root" },
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
    expect(env.repo.find(res.sessionId)?.session.model).toBe("paid-1");
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(res.sessionId)?.session.model).toBe("free-1");
  });

  it("keeps a paid model the owner approved, instead of swapping it for a free one", () => {
    const provider = catalog("pi");
    provider.models = [
      { ...provider.models[0], id: "opencode-go/free-1", free: true },
      { ...provider.models[0], id: "opencode-go/glm-5.3", free: false },
    ] as ProviderInfo["models"];
    const wanted = { provider: "pi", model: "opencode-go/glm-5.3" };
    expect(
      freeSessionTarget([provider], wanted, { approvedPaidModels: ["opencode-go/glm-5.3"] }),
    ).toMatchObject({ model: "opencode-go/glm-5.3", fellBack: false });
    expect(freeSessionTarget([provider], wanted)).toMatchObject({ fellBack: true });
  });

  it("resume: reopening a session on a paid model repairs it to a free one", () => {
    // The launcher applies this to every open and resume, in place: the session keeps its
    // history, branch and task, only its model changes.
    expect(freeSessionTarget([catalog()], { provider: "fake", model: "paid-1" })).toMatchObject({
      provider: "fake",
      model: "free-1",
      fellBack: true,
    });
    expect(
      freeSessionTarget([catalog()], { provider: "fake", model: "free-2", effort: null }),
    ).toMatchObject({ model: "free-2", fellBack: false });
  });

  it("helper: the utility one-shot never runs a paid model", async () => {
    const calls: { providerId: string; model: string | undefined }[] = [];
    const provider = catalog("opencode");
    provider.models = provider.models.map((m) => ({
      ...m,
      id: m.id.replace(/^/, "opencode-go/"),
    }));
    const service = new ProviderUtilityService({
      settings: () => Settings.parse({}),
      oneShot: {
        oneShot: async (providerId, req) => {
          calls.push({ providerId, model: req.model });
          return "answer";
        },
        available: () => ["opencode"],
        freeModel: (providerId, wanted) => {
          const choice = nextFreeModel([provider], { provider: providerId, model: wanted });
          return choice.ok ? choice.model : null;
        },
      },
      warn: () => undefined,
    });
    expect(await service.complete("helper", "s", "p")).toBe("answer");
    expect(calls).toEqual([{ providerId: "opencode", model: "opencode-go/free-1" }]);
  });

  it("retry and fallback: pickTarget skips a paid target for a free one of the same provider", () => {
    const providers = [catalog()];
    const base = { providers, ready: null, limited: {}, now: Date.now() };
    expect(pickTarget({ ...base, preferred: [{ provider: "fake", model: "paid-1" }] })).toEqual({
      provider: "fake",
      model: "free-1",
      effort: null,
    });
    expect(
      pickTarget({
        ...base,
        preferred: [],
        exclude: { provider: "fake", model: "free-1" },
      }),
    ).toEqual({ provider: "fake", model: "free-2", effort: null });
  });

  it("role fallback keeps a named approved paid model, and never picks it unnamed", () => {
    const provider = catalog("pi");
    provider.models = [
      { ...provider.models[0], id: "opencode-go/glm-5.3", free: false, isDefault: true },
    ] as ProviderInfo["models"];
    const glm = { provider: "pi", model: "opencode-go/glm-5.3" };
    const opts = {
      providers: [provider],
      ready: null,
      limited: {},
      now: Date.now(),
      approvedPaidModels: [glm.model],
    };
    expect(pickTarget({ ...opts, preferred: [glm] })).toMatchObject(glm);
    expect(pickTarget({ ...opts, preferred: [] })).toBeNull();
  });

  it("saved default: a paid default is refused, a free one saved as its full id", () => {
    const providers = [catalog()];
    expect(() =>
      assertFreeModel(providers, { provider: "fake", model: "paid-1" }, "Default model"),
    ).toThrow(/not a free model/);
    expect(() =>
      assertFreeModel(providers, { provider: "fake", model: null }, "Default model"),
    ).not.toThrow();
    expect(
      resolveFreeModelList(providers, [{ provider: "fake", model: "free-1" }], "Default model"),
    ).toEqual([{ provider: "fake", model: "free-1" }]);
    expect(() =>
      resolveFreeModelList(providers, [{ provider: "fake", model: "paid-1" }], "Default model"),
    ).toThrow(/not a free model/);
  });

  it("factory: the builder starts on a free model, never the paid default", () => {
    const providers = [catalog("opencode")];
    const ctx = {
      sessions: {
        providers: () => ["opencode"],
        registered: () => ["opencode"],
        placement: () => ({}),
        unavailable: () => [],
        models: () => providers[0]?.models ?? [],
        modelUnavailable: () => null,
        provider: () => providers[0],
        displayName: (id: string) => id,
      },
      settings: {
        get: () => ({
          providers: { agent: { provider: "auto" } },
          models: { custom: {} },
        }),
      },
    } as never;
    expect(
      chooseAgent(ctx, { id: "p1" } as never, { provider: "opencode", model: "paid-1" }, "builder"),
    ).toMatchObject({
      provider: "opencode",
      model: "free-1",
    });
  });

  it("new session: a configured provider with no free model gives way to one that has (the union)", async () => {
    env = createMemoryEnv();
    // OpenCode itself lists nothing free; OpenCode Go does.
    env.providers = [
      fakeProviderInfo("opencode", [
        { id: "opencode/paid", label: "Paid", efforts: [], free: false, dataPolicy: policy },
      ]),
      fakeProviderInfo("opencode-go", [
        { id: "subq-savant-1.4-free", label: "SubQ", efforts: [], free: true, dataPolicy: policy },
      ]),
    ];
    env.settings.update({ providers: { agent: { provider: "opencode" } } });
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "new: union check",
      workspace: {},
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
    expect(env.repo.find(res.sessionId)?.session.provider).toBe("opencode-go");
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(res.sessionId)?.session).toMatchObject({
      provider: "opencode-go",
      model: "subq-savant-1.4-free",
    });
  });

  it("new session: no free model anywhere is queued with the reason, not failed, then starts", async () => {
    env = createMemoryEnv();
    env.providers = [
      fakeProviderInfo("fake", [
        {
          id: "paid-1",
          label: "Paid",
          efforts: [],
          isDefault: true,
          free: false,
          dataPolicy: policy,
        },
        { id: "mystery", label: "Mystery", efforts: [], dataPolicy: policy },
      ]),
    ];
    env.settings.update({ providers: { agent: { provider: "fake" } } });
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "new: wait for a free model",
      workspace: { mode: "repo_root" },
    });
    expect(res.status).toBe("queued");
    if (res.status !== "queued") return;
    const waiting = env.repo.find(res.sessionId);
    expect(waiting?.session.status).toBe("queued");
    expect(waiting?.session.workspace?.waiting?.reason).toMatch(/free model/i);
    expect(waiting?.session.workspace?.waiting?.retryAt).toBeTruthy();
    // A free model appears: the same session starts on it (the queue's retry does this).
    env.providers = [catalog()];
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    const opened = env.calls.find((c) => c.name === "session.start");
    expect(opened?.options.model).toBe("free-1");
    expect(env.repo.find(res.sessionId)?.session.status).not.toBe("failed");
  });

  it("launcher: a start with no free model waits with backoff instead of failing", async () => {
    env = createMemoryEnv();
    const id = env.newSession({ provider: "fake", model: "paid-1", status: "starting" });
    env.providers = [
      fakeProviderInfo("fake", [
        {
          id: "paid-1",
          label: "Paid",
          efforts: [],
          isDefault: true,
          free: false,
          dataPolicy: policy,
        },
      ]),
    ];
    await env.launcher.launch(id, { workspace: { mode: "repo_root" } });
    const queued = env.repo.find(id);
    expect(queued?.session.status).toBe("queued");
    expect(queued?.session.workspace?.waiting?.reason).toMatch(/free model/i);
    expect(queued?.startMeta?.pending?.attempts).toBe(1);
    // It is a wait, not a failure: no run_failed item was raised.
    expect(env.env.inbox.list({ projectId: env.env.githubProject.id })).toHaveLength(0);
  });

  it("launcher: an unchecked model list keeps the session's model and waits, then a good one decides", async () => {
    env = createMemoryEnv();
    const other = fakeProviderInfo("opencode-go", [
      { id: "subq-savant-1.4-free", label: "SubQ", efforts: [], free: true, dataPolicy: policy },
    ]);
    const placeholder = { id: "default", label: "Default", efforts: [], dataPolicy: policy };
    const free = { id: "opencode/x-free", label: "X", efforts: [], free: true, dataPolicy: policy };
    env.providers = [
      { ...fakeProviderInfo("opencode", [placeholder]), modelsChecked: false },
      other,
    ];
    const id = env.newSession({ provider: "opencode", model: free.id, status: "starting" });
    await env.launcher.launch(id, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(id)?.session).toMatchObject({
      provider: "opencode",
      model: free.id,
      status: "queued",
    });

    // The last good list calls its model free: it runs, though the latest check failed.
    env.providers = [{ ...fakeProviderInfo("opencode", [free]), modelsChecked: false }, other];
    const listed = env.newSession({ provider: "opencode", model: free.id, status: "starting" });
    await env.launcher.launch(listed, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(listed)?.session).toMatchObject({ model: free.id, status: "idle" });

    // A good list that lacks the model moves the session, as before.
    env.providers = [
      { ...fakeProviderInfo("opencode", [placeholder]), modelsChecked: true },
      other,
    ];
    const gone = env.newSession({ provider: "opencode", model: free.id, status: "starting" });
    await env.launcher.launch(gone, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(gone)?.session.provider).toBe("opencode-go");
  });

  it("launcher: a list that was read and came back empty never runs the stored model", async () => {
    env = createMemoryEnv();
    const empty = { ...fakeProviderInfo("opencode", []), modelsChecked: true };
    env.providers = [empty];
    const model = "opencode/gone";
    const waits = env.newSession({ provider: "opencode", model, status: "starting" });
    await env.launcher.launch(waits, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(waits)?.session.status).toBe("queued");
    expect(env.calls.some((c) => c.name === "session.start")).toBe(false);

    env.providers = [empty, catalog("other")];
    const moves = env.newSession({ provider: "opencode", model, status: "starting" });
    await env.launcher.launch(moves, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(moves)?.session).toMatchObject({ provider: "other", model: "free-1" });
  });

  it("fallback: a free model that can't run now is skipped, listed by name or not", () => {
    const down = catalog("down");
    down.models = down.models.map((m) => ({ ...m, unavailable: { reason: "not connected" } }));
    const pick = (providers: ProviderInfo[]) =>
      pickTarget({
        preferred: [{ provider: "down", model: "free-1" }],
        providers,
        ready: null,
        limited: {},
        now: Date.now(),
      });
    expect(pick([down, catalog("up")])).toMatchObject({ provider: "up", model: "free-1" });
    expect(pick([down])).toBeNull();
  });

  it("launcher: a session on a provider with no free model moves to the free one that exists", async () => {
    env = createMemoryEnv();
    env.providers = [
      fakeProviderInfo("opencode", [
        {
          id: "opencode/paid",
          label: "Paid",
          efforts: [],
          isDefault: true,
          free: false,
          dataPolicy: policy,
        },
      ]),
      fakeProviderInfo("opencode-go", [
        { id: "subq-savant-1.4-free", label: "SubQ", efforts: [], free: true, dataPolicy: policy },
      ]),
    ];
    const id = env.newSession({ provider: "opencode", model: "opencode/paid", status: "starting" });
    await env.launcher.launch(id, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(id)?.session).toMatchObject({
      provider: "opencode-go",
      model: "subq-savant-1.4-free",
      status: "idle",
      resumeToken: null,
    });
  });

  it.each([
    {
      provider: "opencode",
      short: "hy4-flash-free",
      full: "opencode/hy4-flash-free",
      decoy: "opencode-go/subq-savant-1.4-free",
    },
    {
      provider: "opencode-go",
      short: "subq-savant-1.4-free",
      full: "opencode-go/subq-savant-1.4-free",
      decoy: "opencode/hy4-flash-free",
    },
  ])(
    "start on $provider with the short id $short records $full, never $decoy, queued or not",
    async ({ provider, short, full, decoy }) => {
      env = createMemoryEnv();
      env.providers = [
        // The decoy is the provider's default free model, so an unresolved short id would
        // silently land on it (the reported bug).
        fakeProviderInfo(provider, [
          { id: decoy, label: decoy, efforts: [], isDefault: true, free: true, dataPolicy: policy },
          { id: full, label: full, efforts: ["high"], free: true, dataPolicy: policy },
        ]),
      ];
      // One agent session already working fills the machine-wide limit of one.
      const blocker = env.newSession({ status: "running", workKey: "blocker:one" });
      env.settings.update({ limits: { maxActiveSessions: 1 } });
      const res = await env.sessions.start({
        projectId: env.env.githubProject.id,
        role: "agent",
        startedBy: { kind: "user" },
        purpose: "new: requested model kept",
        provider,
        model: short,
        effort: "high",
        workspace: { mode: "repo_root" },
      });
      expect(res.status).toBe("queued");
      if (res.status !== "queued") return;
      // get_session shows the full id the short one means, never another provider's model.
      expect(env.sessions.detail(res.sessionId).session).toMatchObject({
        provider,
        model: full,
        effort: "high",
        status: "queued",
      });
      env.repo.update(blocker, (s) => ({ ...s, status: "idle" }));
      env.sessions.startQueued(env.repo.get(res.sessionId));
      expect(env.sessions.detail(res.sessionId).session).toMatchObject({
        provider,
        model: full,
      });
      // And the start runs that same model (it is free), with no fallback recorded.
      await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
      const opened = env.calls.find((c) => c.name === "session.start");
      expect(opened?.options.model).toBe(full);
      expect(env.sessions.detail(res.sessionId).startMeta?.modelFallback).toBeUndefined();
    },
  );

  it("a short id that matches several models is refused, listing the full references", async () => {
    env = createMemoryEnv();
    env.providers = [
      fakeProviderInfo("opencode", [
        {
          id: "opencode/shared-free",
          label: "Shared",
          efforts: [],
          free: true,
          dataPolicy: policy,
        },
        {
          id: "opencode-go/shared-free",
          label: "Shared",
          efforts: [],
          free: true,
          dataPolicy: policy,
        },
      ]),
    ];
    let failure: { code?: string; message?: string } = {};
    try {
      await env.sessions.start({
        projectId: env.env.githubProject.id,
        role: "agent",
        startedBy: { kind: "user" },
        purpose: "new: ambiguous short id",
        provider: "opencode",
        model: "shared-free",
        workspace: { mode: "repo_root" },
      });
    } catch (error) {
      failure = error as { code?: string; message?: string };
    }
    expect(failure).toMatchObject({ code: "unknown_model" });
    expect(failure.message).toContain("opencode/shared-free");
    expect(failure.message).toContain("opencode-go/shared-free");
    expect(env.repo.activeWork(env.env.githubProject.id)).toEqual([]);
  });

  it("a short id that matches nothing is refused, never replaced by a free model", async () => {
    env = createMemoryEnv();
    env.providers = [catalog("opencode")];
    await expect(
      env.sessions.start({
        projectId: env.env.githubProject.id,
        role: "agent",
        startedBy: { kind: "user" },
        purpose: "new: unknown short id",
        provider: "opencode",
        model: "no-such-model",
        workspace: { mode: "repo_root" },
      }),
    ).rejects.toMatchObject({
      code: "unknown_model",
      message: expect.stringContaining("no-such-model"),
    });
    expect(env.repo.activeWork(env.env.githubProject.id)).toEqual([]);
  });

  it("a queued session re-resolves at start: a dead requested model moves with a reason", async () => {
    env = createMemoryEnv();
    env.providers = [
      fakeProviderInfo("opencode", [
        {
          id: "opencode/hy4-flash-free",
          label: "Hy4",
          efforts: [],
          isDefault: true,
          free: true,
          dataPolicy: policy,
        },
        {
          id: "opencode-go/subq-savant-1.4-free",
          label: "SubQ",
          efforts: [],
          free: true,
          dataPolicy: policy,
        },
      ]),
    ];
    const blocker = env.newSession({ status: "running", workKey: "blocker:one" });
    env.settings.update({ limits: { maxActiveSessions: 1 } });
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "new: re-resolve at start",
      provider: "opencode",
      model: "opencode/hy4-flash-free",
      workspace: { mode: "repo_root" },
    });
    expect(res.status).toBe("queued");
    if (res.status !== "queued") return;
    // hy4 is no longer listed when the queued start finally runs.
    env.providers = [
      fakeProviderInfo("opencode", [
        {
          id: "opencode-go/subq-savant-1.4-free",
          label: "SubQ",
          efforts: [],
          free: true,
          dataPolicy: policy,
        },
      ]),
    ];
    env.repo.update(blocker, (s) => ({ ...s, status: "idle" }));
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    const detail = env.sessions.detail(res.sessionId);
    expect(detail.session.model).toBe("opencode-go/subq-savant-1.4-free");
    // The move is on the record, with the reason - never a silent override.
    expect(detail.startMeta?.modelFallback).toMatchObject({
      from: { provider: "opencode", model: "opencode/hy4-flash-free" },
      to: { provider: "opencode", model: "opencode-go/subq-savant-1.4-free" },
    });
    expect(detail.startMeta?.modelFallback?.reason).toBeTruthy();
  });

  it("dead and unknown models are skipped for the next free one", async () => {
    env = createMemoryEnv();
    env.providers = [
      fakeProviderInfo("fake", [
        {
          id: "kimi-k3.1-pro-fast",
          label: "Dead",
          efforts: [],
          isDefault: true,
          free: true,
          dataPolicy: policy,
        },
        { id: "mystery", label: "Mystery", efforts: [], dataPolicy: policy },
        { id: "free-1", label: "Free", efforts: [], free: true, dataPolicy: policy },
      ]),
    ];
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "new: skip dead and unknown",
      provider: "fake",
      workspace: { mode: "repo_root" },
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(res.sessionId)?.session.model).toBe("free-1");
  });
});

describe("a free agent the user turned off", () => {
  const free = (id: string, isDefault = false) => ({
    id,
    label: id,
    efforts: [],
    free: true,
    isDefault,
    dataPolicy: policy,
  });
  /** OpenCode with a Zen default and a Go model beside it. */
  const opencode = () =>
    fakeProviderInfo("opencode", [free("opencode/zen", true), free("opencode-go/go")]);
  const zenOff = { disabled: [], servicesOff: ["opencode/opencode"] };
  const bothOff = { disabled: [], servicesOff: ["opencode/opencode", "opencode/opencode-go"] };
  const start = (e: MemoryEnv) =>
    e.sessions.start({
      projectId: e.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "new: switched off",
      workspace: { mode: "repo_root" },
    });

  it("role default: a new session starts on what is still on", async () => {
    env = createMemoryEnv();
    env.providers = [opencode()];
    env.settings.update({
      providers: { ...zenOff, agent: { provider: "opencode", model: "opencode/zen" } },
    });
    const res = await start(env);
    if (res.status !== "started") throw new Error(res.status);
    await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(res.sessionId)?.session.model).toBe("opencode-go/go");
    expect(env.calls.find((c) => c.name === "session.start")?.options.model).toBe("opencode-go/go");
  });

  it("role default: a provider with everything off gives way to another", async () => {
    env = createMemoryEnv();
    env.providers = [opencode(), catalog("other")];
    env.settings.update({ providers: { ...bothOff, agent: { provider: "opencode" } } });
    const res = await start(env);
    if (res.status !== "started") throw new Error(res.status);
    expect(env.repo.find(res.sessionId)?.session.provider).toBe("other");
  });

  it("last source off: a session waits, then starts once it is on again", async () => {
    env = createMemoryEnv();
    env.providers = [opencode()];
    env.settings.update({ providers: bothOff });
    const id = env.newSession({ provider: "opencode", model: "opencode/zen", status: "starting" });
    await env.launcher.launch(id, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(id)?.session).toMatchObject({ status: "queued", model: "opencode/zen" });
    expect(env.calls.some((c) => c.name === "session.start")).toBe(false);

    env.settings.update({ providers: { servicesOff: [] } });
    await env.launcher.launch(id, { workspace: { mode: "repo_root" } });
    expect(env.calls.find((c) => c.name === "session.start")?.options.model).toBe("opencode/zen");
  });

  it("repair: never crosses to a provider that is turned off", async () => {
    env = createMemoryEnv();
    env.providers = [fakeProviderInfo("opencode", []), catalog("off"), catalog("on")];
    env.providers[0] = { ...(env.providers[0] as ProviderInfo), modelsChecked: true };
    env.settings.update({ providers: { disabled: ["off"] } });
    const id = env.newSession({ provider: "opencode", model: "opencode/zen", status: "starting" });
    await env.launcher.launch(id, { workspace: { mode: "repo_root" } });
    expect(env.repo.find(id)?.session.provider).toBe("on");
  });

  it("a session that already worked there reopens on its own model", async () => {
    env = createMemoryEnv();
    env.providers = [opencode()];
    const id = env.newSession({ provider: "opencode", model: "opencode/zen", status: "starting" });
    vi.spyOn(env.repo, "turnCount").mockReturnValue(1);
    env.settings.update({ providers: bothOff });
    await env.launcher.launch(id, { workspace: { mode: "repo_root" } });
    expect(env.calls.find((c) => c.name === "session.start")?.options.model).toBe("opencode/zen");
  });

  it("limit fallback, helpers and memory: only what is on is picked, named or not", () => {
    const pick = (off: typeof zenOff) =>
      pickTarget({
        preferred: [{ provider: "opencode", model: "opencode/zen" }],
        providers: withTurnedOff([opencode()], off),
        ready: null,
        limited: {},
        now: Date.now(),
      });
    expect(pick(zenOff)).toMatchObject({ model: "opencode-go/go" });
    expect(pick(bothOff)).toBeNull();
    // Utility jobs and memory notes both resolve their model with `nextFreeModel`.
    const ask = { provider: "opencode", model: "opencode/zen" };
    expect(nextFreeModel(withTurnedOff([opencode()], zenOff), ask)).toMatchObject({
      model: "opencode-go/go",
    });
    expect(nextFreeModel(withTurnedOff([opencode()], bothOff), ask).ok).toBe(false);
  });

  it("settings: a list naming one can still be saved", () => {
    const list = [{ provider: "opencode", model: "opencode/zen" }];
    expect(resolveFreeModelList(withTurnedOff([opencode()], bothOff), list)).toEqual(list);
  });
});
