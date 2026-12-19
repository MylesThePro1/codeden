import { describe, expect, it } from "vitest";
import { cheapUtilityModel } from "../src/opencode/models";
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
