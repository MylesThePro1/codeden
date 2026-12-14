import {
  FactoryTuning,
  type ProviderInfo,
  RoleMessageResponse,
  StartSessionResponse,
  ThreadItemsPage,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pickReviewer } from "../src/services/factory/reviewer-choice";
import {
  afterLimit,
  limitReset,
  type RoleFallback,
} from "../src/services/orchestration/role-fallback";
import {
  findModel,
  highestEffort,
  limitKey,
  modelSuggestions,
  pickModel,
} from "../src/services/providers/model-choice";
import { type Harness, startHarness, waitUntil } from "./support/harness";

const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const RESET = new Date(NOW + 3_600_000).toISOString();

/** A provider that can run a role's read-only work. */
const provider = (id: string, models: ProviderInfo["models"]): ProviderInfo => ({
  id,
  displayName: id,
  capabilities: {
    resume: true,
    steer: true,
    interrupt: true,
    approvals: true,
    userQuestions: false,
    subagents: false,
    rollback: false,
    fork: false,
    images: false,
    planMode: false,
    reasoningEffort: true,
    mcp: false,
    skills: false,
    readOnly: true,
  },
  models,
});

const opencode = provider("opencode", [
  { id: "opencode/subq-savant-1.4-free", label: "SubQ Savant 1.4 Free", efforts: ["low", "high"] },
  { id: "opencode/subq-coder-1.4-free", label: "SubQ Coder 1.4 Free", efforts: ["high"] },
  { id: "opencode/default", label: "Default", efforts: [], isDefault: true },
]);

const pick = (over: Partial<Parameters<typeof pickModel>[0]> = {}) =>
  pickModel({
    preferred: [],
    from: { provider: "opencode", model: "opencode/subq-savant-1.4-free" },
    providers: [opencode],
    ready: null,
    limited: {},
    now: NOW,
    ...over,
  });

describe("#2: limits are tracked per provider and model", () => {
  it("switches to another model of the same provider when one is limited", () => {
    const fallback = afterLimit(null, "opencode", "opencode/subq-savant-1.4-free", RESET, NOW);
    const to = pick({ limited: fallback.limited });
    // Before the fix the provider was limited as a whole, so there was nothing to switch to.
    expect(to).toMatchObject({ provider: "opencode", model: "opencode/subq-coder-1.4-free" });
  });

  it("keeps opencode/x and opencode-go/x apart", () => {
    const go = provider("opencode-go", [
      { id: "opencode-go/subq-savant-1.4-free", label: "SubQ Savant 1.4 Free", efforts: [] },
    ]);
    const fallback = afterLimit(null, "opencode", "opencode/subq-savant-1.4-free", RESET, NOW);
    expect(Object.keys(fallback.limited)).toEqual(["opencode/subq-savant-1.4-free"]);
    const to = pick({ providers: [opencode, go], limited: fallback.limited });
    // The other model of the same provider comes first; the other provider stays usable too.
    expect(to?.model).toBe("opencode/subq-coder-1.4-free");
    const onlyGo = pick({
      preferred: [{ provider: "opencode-go", model: "opencode-go/subq-savant-1.4-free" }],
      providers: [opencode, go],
      limited: fallback.limited,
    });
    expect(onlyGo).toMatchObject({ provider: "opencode-go" });
  });

  it("skips every model of a provider with a provider-wide limit", () => {
    const fallback = afterLimit(null, "opencode", null, RESET, NOW);
    expect(fallback.limited).toEqual({ opencode: RESET });
    expect(pick({ limited: fallback.limited })).toBeNull();
  });

  it("remembers the model it left and when the limit resets", () => {
    const first = afterLimit(null, "opencode", "opencode/subq-savant-1.4-free", RESET, NOW);
    expect(first).toMatchObject({
      home: "opencode",
      homeModel: "opencode/subq-savant-1.4-free",
      until: RESET,
    });
    expect(limitReset(first, NOW)).toBe(false);
    expect(limitReset(first, Date.parse(RESET) + 60_000)).toBe(true);
    // A second limit on another model keeps the home and adds the model.
    const second = afterLimit(first, "opencode", "opencode/subq-coder-1.4-free", RESET, NOW);
    expect(second.home).toBe("opencode");
    expect(second.homeModel).toBe("opencode/subq-savant-1.4-free");
    expect(Object.keys(second.limited)).toHaveLength(2);
  });

  it("forgets a limit once it has passed", () => {
    const fallback: RoleFallback = {
      home: "opencode",
      homeModel: null,
      until: RESET,
      limited: { [limitKey("opencode", "x")]: new Date(NOW - 1).toISOString() },
    };
    expect(afterLimit(fallback, "opencode", "y", null, NOW).limited).toEqual({
      [limitKey("opencode", "y")]: new Date(NOW + 3_600_000).toISOString(),
    });
  });
});

describe("#2: model names are checked", () => {
  it("matches a bare name to the full one", () => {
    expect(findModel(opencode.models, "subq-savant-1.4-free")?.id).toBe(
      "opencode/subq-savant-1.4-free",
    );
    expect(findModel(opencode.models, "SubQ Coder 1.4 Free")?.id).toBe(
      "opencode/subq-coder-1.4-free",
    );
  });

  it("refuses an unknown name with suggestions and skips it", () => {
    const missing: string[] = [];
    const to = pick({
      preferred: [{ provider: "opencode", model: "subq-savnt-1.4" }],
      onMissing: (m) => missing.push(...m.suggestions),
    });
    expect(missing).toContain("opencode/subq-savant-1.4-free");
    // The unknown entry is skipped, not fatal: another model still takes over.
    expect(to).not.toBeNull();
    expect(modelSuggestions(opencode.models, "nonsense")).toEqual([]);
  });

  it("uses the highest effort a model supports", () => {
    expect(highestEffort(opencode.models[0])).toBe("high");
    expect(highestEffort(opencode.models[2])).toBeNull();
    expect(pick({ limited: {} })?.effort).toBe("high");
  });

  it("never picks a model of a provider that is not ready", () => {
    expect(pick({ ready: new Set() })).toBeNull();
  });
});

describe("#2: the reviewer uses a different model from the builder", () => {
  it("picks another model of the same provider when there is one", () => {
    const choice = pickReviewer({
      author: { provider: "opencode", model: "opencode/a" },
      tuning: FactoryTuning.parse({ reviewerProvider: "opencode" }),
      available: ["opencode"],
      unavailable: [],
      models: () => [
        { id: "opencode/a", label: "A", efforts: [] },
        { id: "opencode/b", label: "B", efforts: [] },
      ],
    });
    expect(choice).toMatchObject({ wait: false, provider: "opencode", model: "opencode/b" });
  });
});

describe("#2 with the Fake provider: a limited role model moves on", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness({ orchestration: { wake: { debounceMs: 50, maxWaitMs: 300 } } });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("keeps the orchestrator session (branch, history, task) and switches its model", async () => {
    const sent = RoleMessageResponse.parse(
      (
        await h.api("POST", "/orchestration/orchestrator/messages", {
          input: { text: "[fail:usage:once] hello" },
        })
      ).body,
    );
    const id = sent.sessionId;
    const done = await waitUntil(async () => {
      const d = await h.detail(id);
      return d.session.model === "fake-2" && d.session.status === "idle" ? d : undefined;
    });
    expect(done.session.id).toBe(id);
    const page = ThreadItemsPage.parse(
      (await h.api("GET", `/sessions/${id}/threads/${done.session.rootThreadId}/items?limit=500`))
        .body,
    );
    const notice = page.items.find(
      (r) => r.item.kind === "notice" && r.item.code === "provider_switch",
    );
    expect(notice?.item.kind === "notice" ? notice.item.message : "").toContain("Fake 2");
  });

  it("continues an agent session on another model of its provider", async () => {
    const started = StartSessionResponse.parse(
      (
        await h.api("POST", "/sessions", {
          projectId: h.projectId,
          provider: "fake",
          purpose: "Model switch",
          input: { text: "[fail:usage:once] hello" },
        })
      ).body,
    );
    if (started.status !== "started") throw new Error(`not started: ${started.status}`);
    const done = await waitUntil(async () => {
      const d = await h.detail(started.sessionId);
      return d.session.model === "fake-2" && d.session.status === "idle" ? d : undefined;
    });
    // The same session, with its history: only the model changed.
    expect(done.session.id).toBe(started.sessionId);
    expect(done.session.effort).toBe("high");
  });

  it("matches a bare model name to the full one, and refuses an unknown one with suggestions", async () => {
    const started = StartSessionResponse.parse(
      (
        await h.api("POST", "/sessions", {
          projectId: h.projectId,
          provider: "fake",
          model: "Fake 2",
          purpose: "Bare model",
          input: { text: "hello" },
        })
      ).body,
    );
    if (started.status !== "started") throw new Error(`not started: ${started.status}`);
    expect((await h.detail(started.sessionId)).session.model).toBe("fake-2");

    const refused = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      model: "fake-tree",
      purpose: "Unknown model",
      input: { text: "hello" },
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain("Did you mean fake-1, fake-2");
  });
});
