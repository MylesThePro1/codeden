import { describe, expect, it } from "vitest";
import { cheapUtilityModel } from "../src/opencode/models";
import type { OcModel } from "../src/opencode/protocol";

const model = (id: string, providerID: string, input?: number, output?: number): OcModel => ({
  id,
  providerID,
  ...(input !== undefined && output !== undefined ? { cost: [{ input, output }] } : {}),
});

describe("cheapUtilityModel", () => {
  it("picks the cheapest free model of the default's provider", () => {
    const models = [
      model("opus", "anthropic", 5, 25),
      model("free-b", "anthropic", 0, 0),
      model("free-a", "anthropic", 0, 0),
      model("free-elsewhere", "other", 0, 0),
    ];
    expect(cheapUtilityModel(models, models[0])).toEqual({ providerID: "anthropic", id: "free-b" });
  });

  it("never picks a paid model without the owner choosing one", () => {
    const models = [model("opus", "anthropic", 5, 25), model("haiku", "anthropic", 1, 5)];
    expect(cheapUtilityModel(models, models[0])).toBeUndefined();
  });
});
