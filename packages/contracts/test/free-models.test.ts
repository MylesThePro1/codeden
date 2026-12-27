import { describe, expect, it } from "vitest";
import {
  freeModelBlockReason,
  freeModels,
  freeProvider,
  hasFreeModel,
  isNamedOnlyModel,
  knownDeadReason,
  nextFreeModel,
  type ProviderInfo,
} from "../src";

const provider = (
  id: string,
  models: { id: string; free?: boolean; isDefault?: boolean; unavailable?: boolean }[],
): ProviderInfo =>
  ({
    id,
    displayName: id,
    capabilities: {},
    models: models.map((m) => ({
      label: m.id,
      efforts: [],
      dataPolicy: { training: "unknown", retention: "unknown", source: null, checkedAt: null },
      ...(m.free === undefined ? {} : { free: m.free }),
      ...(m.isDefault ? { isDefault: true } : {}),
      ...(m.unavailable ? { unavailable: { reason: "endpoint down" } } : {}),
      id: m.id,
    })),
  }) as unknown as ProviderInfo;

const opencode = provider("opencode", [
  { id: "opencode-go/muse-ember-1.1", free: false, isDefault: true },
  { id: "opencode-go/muse-ember-1.1-free", free: true },
  { id: "opencode/unknown-model" },
  { id: "opencode-go/subq-savant-1.4-free", free: true },
]);

describe("free-models policy", () => {
  it("builds the allowlist from the live catalog, only explicitly free models", () => {
    // muse-ember-1.1-free is listed free but retired (known dead), so it is left out.
    expect(freeModels([opencode]).map((m) => m.model.id)).toEqual([
      "opencode-go/subq-savant-1.4-free",
    ]);
    expect(hasFreeModel([opencode], "opencode")).toBe(true);
  });

  it("blocks unknown free status and paid models", () => {
    expect(freeModelBlockReason({ id: "opencode/x" }, "opencode")).toMatch(
      /unknown or it is a paid/,
    );
    expect(freeModelBlockReason({ id: "opencode/x", free: false }, "opencode")).toMatch(
      /unknown or it is a paid/,
    );
    expect(freeModelBlockReason({ id: "opencode/x", free: true }, "opencode")).toBeNull();
  });

  it("regression: the non-free muse-ember-1.1 can never be selected", () => {
    const choice = nextFreeModel([opencode], {
      provider: "opencode",
      model: "opencode-go/muse-ember-1.1",
    });
    expect(choice).toMatchObject({
      ok: true,
      provider: "opencode",
      model: "opencode-go/subq-savant-1.4-free",
      fellBack: true,
    });
    expect(choice.ok && choice.model).not.toBe("opencode-go/muse-ember-1.1");
  });

  it("falls to the next free model of the same provider, never another provider", () => {
    const claude = provider("claude", [{ id: "opus", free: false, isDefault: true }]);
    const choice = nextFreeModel([opencode, claude], {
      provider: "opencode",
      model: "opencode/unknown-model",
    });
    expect(choice).toMatchObject({ ok: true, provider: "opencode" });
    const blocked = nextFreeModel([claude], { provider: "claude", model: "opus" });
    expect(blocked.ok).toBe(false);
  });

  it("keeps a free model as asked, and refuses when nothing free is left", () => {
    expect(
      nextFreeModel([opencode], {
        provider: "opencode",
        model: "opencode-go/subq-savant-1.4-free",
      }),
    ).toMatchObject({ ok: true, model: "opencode-go/subq-savant-1.4-free", fellBack: false });
    const paidOnly = provider("opencode", [{ id: "opencode-go/paid", free: false }]);
    expect(nextFreeModel([paidOnly], { provider: "opencode", model: "opencode-go/paid" }).ok).toBe(
      false,
    );
  });

  it("never offers a known-dead model", () => {
    expect(knownDeadReason("opencode-go/deepseek-v4.1-flash-fast")).toMatch(/endpoint/);
    const dead = provider("opencode", [
      { id: "opencode-go/kimi-k3.1-pro-fast", free: true, isDefault: true },
      { id: "opencode-go/other-free", free: true },
    ]);
    expect(freeModels([dead]).map((m) => m.model.id)).toEqual(["opencode-go/other-free"]);
    expect(
      nextFreeModel([dead], { provider: "opencode", model: "opencode-go/kimi-k3.1-pro-fast" }),
    ).toMatchObject({ ok: true, model: "opencode-go/other-free", fellBack: true });
  });

  it("unions the free providers: a configured one with no free model gives way to one that has", () => {
    const paidOnly = provider("opencode", [{ id: "opencode/paid", free: false }]);
    const go = provider("opencode-go", [{ id: "subq-savant-1.4-free", free: true }]);
    expect(freeProvider([paidOnly, go], "opencode")).toBe("opencode-go");
    // The asked provider wins when it has one, and none listed yet can't be judged.
    expect(freeProvider([go, paidOnly], "opencode-go")).toBe("opencode-go");
    expect(freeProvider([paidOnly], "opencode")).toBeUndefined();
    const unlisted = provider("opencode", []);
    expect(freeProvider([unlisted, go], "opencode")).toBe("opencode");
  });

  it("skips unavailable models", () => {
    const down = provider("opencode", [
      { id: "opencode-go/a-free", free: true, isDefault: true, unavailable: true },
      { id: "opencode-go/b-free", free: true },
    ]);
    expect(nextFreeModel([down], { provider: "opencode", model: null })).toMatchObject({
      ok: true,
      model: "opencode-go/b-free",
    });
  });
});

describe("free-models fallback while OpenCode Go is active", () => {
  const goActive = provider("opencode", [
    { id: "opencode/deepseek-v4.1-flash-free", free: true, isDefault: true, unavailable: true },
    { id: "opencode/subq-savant-1.4-free", free: true, unavailable: true },
    { id: "opencode-go/iceman-contributor-free", free: true },
    { id: "opencode-go/subq-savant-1.4-free", free: true },
  ]);

  it("moves a refused Zen model to its OpenCode Go twin", () => {
    expect(
      nextFreeModel([goActive], { provider: "opencode", model: "opencode/subq-savant-1.4-free" }),
    ).toMatchObject({ ok: true, model: "opencode-go/subq-savant-1.4-free", fellBack: true });
  });

  it("never falls back to an unavailable Zen default", () => {
    expect(
      nextFreeModel([goActive], {
        provider: "opencode",
        model: "opencode/deepseek-v4.1-flash-free",
      }),
    ).toMatchObject({ ok: true, model: "opencode-go/iceman-contributor-free", fellBack: true });
    expect(nextFreeModel([goActive], { provider: "opencode" })).toMatchObject({
      ok: true,
      model: "opencode-go/iceman-contributor-free",
    });
  });

  it("says why a free model may not run on Pi", () => {
    const free = (id: string) => ({ id, free: true });
    expect(freeModelBlockReason(free("opencode-go/subq-savant-1.4-free"), "pi")).toBeNull();
    expect(freeModelBlockReason(free("opencode/deepseek-v4.1-flash-free"), "pi")).toMatch(
      /only run in OpenCode/,
    );
    expect(freeModelBlockReason(free("openrouter/some-free-model"), "pi")).toMatch(/ends in :free/);
    expect(freeModelBlockReason(free("no-provider"), "pi")).toMatch(/need their provider/);
    expect(
      freeModelBlockReason({ id: "opencode-go/muse-spark-1.3-contributor", free: false }, "pi"),
    ).toMatch(/paid/);
  });
});

describe("OpenRouter's free models on Pi", () => {
  const lightning = { id: "openrouter/nvidia/nemotron-3.5-lightning:free", free: true };
  const pi = provider("pi", [
    { ...lightning, isDefault: true },
    { id: "openrouter/anthropic/claude", free: false },
    { id: "opencode-go/beam-contributor", free: true },
  ]);

  it("may run, but only the ids ending in :free that are listed as free", () => {
    expect(freeModelBlockReason(lightning, "pi")).toBeNull();
    expect(freeModelBlockReason({ ...lightning, free: false }, "pi")).toMatch(/paid model/);
    expect(freeModelBlockReason({ id: lightning.id }, "pi")).toMatch(/unknown/);
    expect(freeModelBlockReason({ id: "openrouter/free", free: true }, "pi")).toMatch(/:free/);
    expect(freeModelBlockReason(lightning, "opencode")).not.toBeNull();
    expect(isNamedOnlyModel(lightning, "pi")).toBe(true);
    expect(isNamedOnlyModel({ id: "opencode-go/beam-contributor" }, "pi")).toBe(false);
    expect(isNamedOnlyModel({ id: "freebuff" }, "freebuff")).toBe(true);
    expect(isNamedOnlyModel({ id: "particle/particle-1" }, "capy")).toBe(true);
  });

  it("runs when it is named", () => {
    expect(nextFreeModel([pi], { provider: "pi", model: lightning.id })).toMatchObject({
      ok: true,
      model: lightning.id,
      fellBack: false,
    });
    const alone = provider("pi", [lightning]);
    expect(nextFreeModel([alone], { provider: "pi", model: lightning.id }).ok).toBe(true);
  });

  it("is never picked for work that did not name it, even as the default or the last one left", () => {
    expect(nextFreeModel([pi], { provider: "pi" })).toMatchObject({
      model: "opencode-go/beam-contributor",
    });
    expect(
      nextFreeModel([pi], { provider: "pi", model: "opencode-go/removed-free" }),
    ).toMatchObject({ model: "opencode-go/beam-contributor", fellBack: true });
    const alone = provider("pi", [lightning]);
    expect(nextFreeModel([alone], { provider: "pi" }).ok).toBe(false);
    expect(hasFreeModel([alone], "pi")).toBe(false);
    expect(freeProvider([alone], "pi")).toBeUndefined();
    expect(freeModels([pi]).map((m) => m.model.id)).toEqual(["opencode-go/beam-contributor"]);
  });
});

describe("Google's free tier on Pi", () => {
  const helium = { id: "google/gemini-helium", free: true };

  it("may run only the models Google has a free tier for, and only when named", () => {
    expect(freeModelBlockReason(helium, "pi")).toBeNull();
    expect(freeModelBlockReason({ id: "google/gemini-4-carbon", free: true }, "pi")).toMatch(
      /free tier/,
    );
    const pi = provider("pi", [
      { ...helium, isDefault: true },
      { id: "opencode-go/beam-contributor", free: true },
    ]);
    expect(nextFreeModel([pi], { provider: "pi", model: helium.id })).toMatchObject({
      model: helium.id,
      fellBack: false,
    });
    expect(nextFreeModel([pi], { provider: "pi" })).toMatchObject({
      model: "opencode-go/beam-contributor",
    });
  });
});

describe("a free provider added to Pi", () => {
  const beam = { id: "kilo/reflection/beam-contributor", free: true };
  it("runs when named and priced at zero, and is never picked otherwise", () => {
    expect(freeModelBlockReason(beam, "pi")).toBeNull();
    expect(freeModelBlockReason({ ...beam, free: false }, "pi")).toMatch(/paid model/);
    const pi = provider("pi", [beam, { id: "opencode-go/iceman-free", free: true }]);
    expect(nextFreeModel([pi], { provider: "pi", model: beam.id })).toMatchObject({
      model: beam.id,
    });
    // The same model on another service is a twin, but still not one to land on unasked.
    expect(
      nextFreeModel([pi], { provider: "pi", model: "opencode-go/beam-contributor" }),
    ).toMatchObject({ model: "opencode-go/iceman-free", fellBack: true });
  });
});
