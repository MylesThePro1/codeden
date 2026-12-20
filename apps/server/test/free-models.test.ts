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
  it("new session: a paid model falls to the next free model", async () => {
    env = createMemoryEnv();
    env.providers = [catalog()];
    const res = await env.sessions.start({
      projectId: env.env.githubProject.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "new: free check",
      provider: "fake",
      model: "paid-1",
      workspace: {},
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
    expect(env.repo.find(res.sessionId)?.session.model).toBe("free-1");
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
      workspace: {},
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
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
      workspace: {},
    });
    expect(res.status).toBe("started");
    if (res.status !== "started") return;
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
});
