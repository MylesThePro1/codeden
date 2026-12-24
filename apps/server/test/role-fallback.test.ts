import type { ModelInfo, ProviderCapabilities, ProviderInfo } from "@codeden/contracts";
import { UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  afterLimit,
  earliestLimit,
  limitedUntil,
  pickTarget,
  sameTarget,
  targetKey,
  targetName,
} from "../src/services/orchestration/role-fallback";
import { effortFor, highestEffort } from "../src/services/providers/model-choice";

const caps = (over: Partial<ProviderCapabilities> = {}): ProviderCapabilities =>
  ({ readOnly: true, reasoningEffort: true, ...over }) as ProviderCapabilities;

const model = (id: string, over: Partial<ModelInfo> = {}): ModelInfo => ({
  id,
  label: id,
  efforts: [],
  // The free marker is not what these tests exercise: a model is free unless a test says not.
  free: true,
  dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
  ...over,
});

const provider = (
  id: string,
  models: ModelInfo[] = [],
  over: Partial<ProviderCapabilities> = {},
): ProviderInfo => ({
  id,
  displayName: id,
  capabilities: caps(over),
  models,
});

const now = Date.parse("2026-12-13T12:00:00.000Z");
const later = (ms: number) => new Date(now + ms).toISOString();

describe("model targets", () => {
  it("keys a target by provider and model, so models of one provider count apart", () => {
    expect(targetKey({ provider: "opencode", model: "opencode/x" })).toBe("opencode::opencode/x");
    expect(targetKey({ provider: "opencode", model: "opencode-go/x" })).toBe(
      "opencode::opencode-go/x",
    );
    expect(targetKey({ provider: "codex", model: null })).toBe("codex");
    expect(sameTarget({ provider: "a", model: null }, { provider: "a", model: null })).toBe(true);
    expect(sameTarget({ provider: "a", model: "x" }, { provider: "a", model: "y" })).toBe(false);
  });

  it("treats a bare provider limit as covering all of its models, and model limits apart", () => {
    const limited = { opencode: later(60_000), "opencode::opencode-go/x": later(120_000) };
    expect(limitedUntil(limited, { provider: "opencode", model: "opencode/x" }, now)).toBe(
      later(60_000),
    );
    expect(limitedUntil(limited, { provider: "opencode", model: "opencode-go/x" }, now)).toBe(
      later(120_000),
    );
    expect(limitedUntil(limited, { provider: "codex", model: null }, now)).toBeNull();
    // An expired limit no longer counts, a model's own still does.
    expect(
      limitedUntil(limited, { provider: "opencode", model: "opencode/x" }, now + 61_000),
    ).toBeNull();
    expect(
      limitedUntil(limited, { provider: "opencode", model: "opencode-go/x" }, now + 61_000),
    ).toBe(later(120_000));
  });

  it("records the failed target and keeps where the role came from", () => {
    const first = afterLimit(null, { provider: "opencode", model: "a" }, later(60_000), now);
    expect(first).toMatchObject({ home: "opencode", homeModel: "a", until: later(60_000) });
    expect(first.limited["opencode::a"]).toBe(later(60_000));
    const second = afterLimit(first, { provider: "opencode", model: "b" }, later(30_000), now);
    expect(second.home).toBe("opencode");
    expect(second.homeModel).toBe("a");
    expect(second.until).toBe(later(60_000));
    expect(second.limited["opencode::b"]).toBe(later(30_000));
    expect(earliestLimit(second.limited, now)).toBe(later(30_000));
  });
});

describe("pickTarget", () => {
  const providers = [
    provider("opencode", [model("a"), model("b"), model("c")]),
    provider("codex", [model("gpt")]),
  ];
  const base = { providers, ready: null, limited: {}, now, readOnly: true };

  it("skips a model whose window can't hold the session's current context", () => {
    const pi = [
      provider("pi", [
        model("opencode-go/iceman", { contextWindow: 262_144 }),
        model("opencode-go/beam", { contextWindow: 1_048_576 }),
        model("opencode-go/unknown-window"),
      ]),
    ];
    const preferred = [
      { provider: "pi", model: "opencode-go/iceman" },
      { provider: "pi", model: "opencode-go/beam" },
    ];
    const pick = (minContext?: number) =>
      pickTarget({ ...base, providers: pi, preferred, strictPreferred: true, minContext })?.model;
    expect(pick(120_000)).toBe("opencode-go/iceman");
    expect(pick(500_000)).toBe("opencode-go/beam");
    expect(pick(2_000_000)).toBeUndefined();
    expect(pick(undefined)).toBe("opencode-go/iceman");
    // A model with no listed window is not judged.
    expect(
      pickTarget({
        ...base,
        providers: pi,
        preferred: [{ provider: "pi", model: "opencode-go/unknown-window" }],
        minContext: 2_000_000,
      })?.model,
    ).toBe("opencode-go/unknown-window");
  });

  it("reaches an OpenRouter model only through the ordered list", () => {
    const backup = "openrouter/nvidia/nemotron-3.5-lightning:free";
    const pi = [provider("pi", [model("opencode-go/beam"), model(backup)])];
    const exclude = { provider: "pi", model: "opencode-go/beam" };
    expect(pickTarget({ ...base, providers: pi, preferred: [], exclude })).toBeNull();
    const preferred = [{ provider: "pi", model: backup }];
    expect(pickTarget({ ...base, providers: pi, preferred, exclude })?.model).toBe(backup);
  });

  it("takes the ordered list first", () => {
    expect(pickTarget({ ...base, preferred: [{ provider: "codex", model: "gpt" }] })).toEqual({
      provider: "codex",
      model: "gpt",
      effort: null,
    });
  });

  it("skips a limited model but keeps the other models of its provider", () => {
    const limited = { "opencode::a": later(60_000) };
    expect(
      pickTarget({
        ...base,
        preferred: [
          { provider: "opencode", model: "a" },
          { provider: "opencode", model: "b" },
        ],
        limited,
      }),
    ).toEqual({ provider: "opencode", model: "b", effort: null });
  });

  it("skips a model the provider no longer lists", () => {
    expect(
      pickTarget({
        ...base,
        preferred: [{ provider: "opencode", model: "gone" }],
        providers: [providers[0] as ProviderInfo],
      }),
    ).toEqual({ provider: "opencode", model: "a", effort: null });
  });

  it("only takes a provider that is ready and, for a role, can run read-only", () => {
    const notReady = pickTarget({
      ...base,
      preferred: [],
      providers: [provider("opencode", [model("a")]), provider("codex", [model("gpt")])],
      ready: new Set(["codex"]),
    });
    expect(notReady?.provider).toBe("codex");
    const cannotRead = pickTarget({
      ...base,
      preferred: [{ provider: "opencode", model: "a" }],
      providers: [
        provider("opencode", [model("a")], { readOnly: false }),
        provider("codex", [model("gpt")]),
      ],
      ready: new Set(["opencode", "codex"]),
    });
    expect(cannotRead?.provider).toBe("codex");
  });

  it("returns null when every target is limited", () => {
    expect(
      pickTarget({
        ...base,
        preferred: [],
        limited: {
          opencode: later(60_000),
          codex: later(60_000),
        },
      }),
    ).toBeNull();
  });

  it("never picks the target that just failed", () => {
    expect(
      pickTarget({
        ...base,
        preferred: [{ provider: "opencode", model: "a" }],
        providers: [provider("opencode", [model("a")])],
        exclude: { provider: "opencode", model: "a" },
      }),
    ).toBeNull();
  });

  it("never picks a paid or unknown-free model", () => {
    expect(
      pickTarget({
        ...base,
        preferred: [{ provider: "opencode", model: "paid" }],
        providers: [
          provider("opencode", [
            model("paid", { free: false, isDefault: true }),
            model("unknown", { free: undefined }),
            model("free"),
          ]),
        ],
      }),
    ).toEqual({ provider: "opencode", model: "free", effort: null });
  });
});

describe("effort", () => {
  const p = provider("x", [
    model("m", { efforts: ["low", "medium", "max"], defaultEffort: "low" }),
    model("plain"),
  ]);

  it("uses the highest level a model supports when none is asked", () => {
    expect(highestEffort(p.models[0])).toBe("max");
    expect(highestEffort(p.models[1])).toBeNull();
    expect(effortFor(p, "m", null)).toBe("max");
  });

  it("keeps an asked level the model supports and drops one it doesn't", () => {
    expect(effortFor(p, "m", "medium")).toBe("medium");
    expect(effortFor(p, "m", "minimal")).toBe("max");
    expect(effortFor(p, "plain", "high")).toBeNull();
  });
});

describe("targetName", () => {
  it("names the provider and its model's label", () => {
    expect(
      targetName([provider("opencode", [model("opencode-go/x", { label: "Free One" })])], {
        provider: "opencode",
        model: "opencode-go/x",
      }),
    ).toBe("opencode · Free One");
    // A model the provider doesn't list keeps its id, so a notice can name it.
    expect(targetName([], { provider: "opencode", model: "x" })).toBe("opencode · x");
  });
});
