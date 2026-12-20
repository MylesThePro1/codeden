import { describe, expect, it } from "vitest";
import { cheapUtilityModel, freeStatusOf, openCodeModelList } from "../src/opencode/models";
import type { OcModel } from "../src/opencode/protocol";

const model = (id: string, providerID: string, input?: number, output?: number): OcModel => ({
  id,
  providerID,
  ...(input !== undefined && output !== undefined ? { cost: [{ input, output }] } : {}),
});

describe("cheapUtilityModel", () => {
  it("picks a free model of the default's sub-provider", () => {
    const models = [
      model("opus", "opencode", 5, 25),
      model("free-b", "opencode", 0, 0),
      model("free-a", "opencode", 0, 0),
      model("free-elsewhere", "opencode-go", 0, 0),
    ];
    expect(cheapUtilityModel(models, models[0])).toEqual({ providerID: "opencode", id: "free-b" });
  });

  it("never picks a paid model without the owner choosing one", () => {
    const models = [
      model("opus", "opencode", 5, 25),
      model("haiku", "opencode", 1, 5),
      model("muse-ember-1.1", "opencode-go", 2, 8),
    ];
    expect(cheapUtilityModel(models, models[0])).toBeUndefined();
  });

  it("accepts a -free marker with no listed price, and skips unknown ones", () => {
    const models = [model("mystery", "opencode"), model("subq-savant-1.4-free", "opencode-go")];
    expect(cheapUtilityModel(models, models[0])).toEqual({
      providerID: "opencode-go",
      id: "subq-savant-1.4-free",
    });
  });

  it("leaves out a sub-provider that isn't OpenCode or OpenCode Go", () => {
    const models = [model("cheap", "anthropic", 0, 0), model("free", "opencode-go", 0, 0)];
    expect(cheapUtilityModel(models, models[0])).toEqual({
      providerID: "opencode-go",
      id: "free",
    });
  });
});

describe("freeStatusOf (the live catalog's free markers)", () => {
  it("regression: the non-free muse-ember-1.1 is paid while its -free sibling is free", () => {
    expect(freeStatusOf(model("muse-ember-1.1", "opencode-go", 2, 8))).toBe(false);
    expect(freeStatusOf(model("muse-ember-1.1-free", "opencode-go"))).toBe(true);
  });

  it("a listed price wins over a free-looking name; no price and no marker is unknown", () => {
    expect(freeStatusOf(model("something-free", "opencode", 1, 5))).toBe(false);
    expect(freeStatusOf(model("mystery", "opencode"))).toBeUndefined();
    expect(freeStatusOf(model("zero-cost", "opencode", 0, 0))).toBe(true);
  });

  it("reads a price stated only in a context tier: zero is free, anything above is paid", () => {
    const tier = (input: number, output: number): OcModel => ({
      id: "mystery",
      providerID: "opencode",
      cost: [{ tier: { type: "context", size: 1000 }, input, output }],
    });
    expect(freeStatusOf(tier(0, 0))).toBe(true);
    expect(freeStatusOf(tier(1, 5))).toBe(false);
    // One lone zero says nothing about the rest of the price: unknown, not free.
    expect(freeStatusOf({ id: "mystery", cost: [{ input: 0 }] })).toBeUndefined();
  });
});

describe("openCodeModelList (the union of sub-providers)", () => {
  it("keeps a free OpenCode Go model offered when one provider read omits opencode-go", () => {
    const models: OcModel[] = [
      { id: "subq-savant-1.4-free", providerID: "opencode-go" },
      { id: "muse-ember-1.1", providerID: "opencode-go", cost: [{ input: 2, output: 8 }] },
      { id: "mystery", providerID: "opencode-go" },
    ];
    const list = openCodeModelList(models, [{ id: "opencode", name: "OpenCode" }]);
    const byId = new Map(list.map((m) => [m.id, m]));
    // Its provider entry is missing from this read, but the free model itself is listed.
    expect(byId.get("opencode-go/subq-savant-1.4-free")?.unavailable).toBeUndefined();
    // A paid or unknown-free model of the same sub-provider is still not offered as ready.
    expect(byId.get("opencode-go/muse-ember-1.1")?.unavailable?.reason).toMatch(
      /not connected in OpenCode/,
    );
    expect(byId.get("opencode-go/mystery")?.unavailable?.reason).toMatch(/not connected/);
  });
});
