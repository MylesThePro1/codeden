import { describe, expect, it } from "vitest";
import {
  cheapUtilityModel,
  freeStatusOf,
  GO_ON_PI,
  offered,
  withGoActive,
  ZEN_WHILE_GO_ACTIVE,
} from "../src/opencode/models";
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

describe("withGoActive", () => {
  const info = (id: string, unavailable?: { reason: string }) =>
    ({ id, label: id, efforts: [], ...(unavailable ? { unavailable } : {}) }) as never;

  it("marks every Zen model unavailable once Go is active, and leaves Go models alone", () => {
    const list = [
      info("opencode/deepseek-v4.1-flash-free"),
      info("opencode-go/subq-savant-1.4-free"),
      info("opencode/iceman-free", { reason: "endpoint down" }),
    ];
    expect(withGoActive(list, false)).toEqual(list);
    const marked = withGoActive(list, true) as { id: string; unavailable?: { reason: string } }[];
    expect(marked[0]?.unavailable?.reason).toBe(ZEN_WHILE_GO_ACTIVE);
    expect(marked[1]?.unavailable).toBeUndefined();
    expect(marked[2]?.unavailable?.reason).toBe("endpoint down");
  });

  it("offers Zen and leaves Go models to Pi", () => {
    const list = [info("opencode/iceman-free"), info("opencode-go/iceman-contributor-free")];
    const reasons = (goActive: boolean) =>
      (offered(list, goActive) as { unavailable?: { reason: string } }[]).map(
        (m) => m.unavailable?.reason,
      );
    expect(reasons(false)).toEqual([undefined, GO_ON_PI]);
    expect(reasons(true)).toEqual([ZEN_WHILE_GO_ACTIVE, GO_ON_PI]);
  });
});
