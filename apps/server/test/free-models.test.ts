import { nextFreeModel, type ProviderInfo, Settings } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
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
    { provider: "opencode", model: "opencode/hy4-flash-free" },
    { provider: "opencode-go", model: "opencode-go/subq-savant-1.4-free" },
  ])(
    "start on $provider keeps the requested model $model while queued and after",
    async ({ provider, model }) => {
      env = createMemoryEnv();
      env.providers = [
        fakeProviderInfo(provider, [
          {
            id: model,
            label: model,
            efforts: ["high"],
            isDefault: true,
            free: true,
            dataPolicy: policy,
          },
          {
            id: `${provider}-other-free`,
            label: "Other free",
            efforts: [],
            free: true,
            dataPolicy: policy,
          },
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
        model,
        effort: "high",
        workspace: { mode: "repo_root" },
      });
      expect(res.status).toBe("queued");
      if (res.status !== "queued") return;
      // get_session shows exactly what was asked, never a silently resolved model.
      expect(env.sessions.detail(res.sessionId).session).toMatchObject({
        provider,
        model,
        effort: "high",
        status: "queued",
      });
      env.repo.update(blocker, (s) => ({ ...s, status: "idle" }));
      env.sessions.startQueued(env.repo.get(res.sessionId));
      expect(env.sessions.detail(res.sessionId).session).toMatchObject({ provider, model });
      // And the start runs that same model (it is free), with no fallback recorded.
      await env.launcher.launch(res.sessionId, { workspace: { mode: "repo_root" } });
      const opened = env.calls.find((c) => c.name === "session.start");
      expect(opened?.options.model).toBe(model);
      expect(env.sessions.detail(res.sessionId).startMeta?.modelFallback).toBeUndefined();
    },
  );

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
