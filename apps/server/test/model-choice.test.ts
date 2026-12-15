import type { ProviderInfo } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { modelNeedingProvider, resolveModel } from "../src/services/providers/model-choice";

const provider = (id: string, models: { id: string; label?: string; resolvedId?: string }[]) =>
  ({
    id,
    displayName: id,
    capabilities: {},
    models: models.map((m) => ({ label: m.id, efforts: [], ...m })),
  }) as unknown as ProviderInfo;

const providers = [
  provider("opencode", [
    { id: "subq/subq-savant-1.4-free", label: "SubQ Savant 1.4" },
    { id: "opencode-go/other-free", label: "Other Free" },
    { id: "alias-model", resolvedId: "subq/subq-savant-1.4-free" },
  ]),
  provider("codex", [{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol" }]),
];

describe("resolveModel", () => {
  it("takes an exact id, on any provider", () => {
    expect(resolveModel(providers, { model: "gpt-6.1-sol" })).toEqual({
      ok: true,
      provider: "codex",
      model: "gpt-6.1-sol",
    });
  });

  it("matches a bare name to the full id it can only mean", () => {
    expect(resolveModel(providers, { model: "subq-savant-1.4-free" })).toEqual({
      ok: true,
      provider: "opencode",
      model: "subq/subq-savant-1.4-free",
    });
    expect(resolveModel(providers, { model: "savant 1.4" })).toMatchObject({ ok: true });
  });

  it("splits a provider prefix and follows an alias to the id it runs", () => {
    expect(resolveModel(providers, { model: "opencode/other-free" })).toEqual({
      ok: true,
      provider: "opencode",
      model: "opencode-go/other-free",
    });
    expect(resolveModel(providers, { model: "alias-model" })).toEqual({
      ok: true,
      provider: "opencode",
      model: "alias-model",
    });
  });

  it("refuses an unknown name with the closest suggestions", () => {
    const out = resolveModel(providers, { model: "savant 9" });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toContain("Unknown model");
      expect(out.suggestions[0]?.model).toBe("subq/subq-savant-1.4-free");
    }
  });

  it("names the listed id a bare tail belongs to, and nothing for a listed or unknown id", () => {
    const oc = providers[0] as ProviderInfo;
    expect(modelNeedingProvider(oc, "subq-savant-1.4-free")).toBe("subq/subq-savant-1.4-free");
    expect(modelNeedingProvider(oc, "subq/subq-savant-1.4-free")).toBeNull();
    expect(modelNeedingProvider(oc, "nope")).toBeNull();
    expect(modelNeedingProvider(oc, null)).toBeNull();
    expect(modelNeedingProvider(undefined, "subq-savant-1.4-free")).toBeNull();
    expect(modelNeedingProvider(provider("codex", []), "gpt-6.1-sol")).toBeNull();
  });

  it("refuses a name two models share, naming them by provider", () => {
    const twins = [provider("a", [{ id: "shared" }]), provider("b", [{ id: "shared" }])];
    const out = resolveModel(twins, { model: "shared" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain("a/shared, b/shared");
  });
});
