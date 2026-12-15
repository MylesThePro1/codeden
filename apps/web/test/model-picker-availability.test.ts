import { describe, expect, it } from "vitest";
import { modelAvailability } from "../src/components/composer/model-picker/logic";

// #61: a model under an unconnected sub-provider is marked unavailable in the picker
// with the command that connects it; a connected sub-provider's models stay ready.
describe("model availability in the picker (#61)", () => {
  it("marks a model whose sub-provider is not connected unavailable with its fix", () => {
    expect(
      modelAvailability({
        unavailable: {
          reason: "openai is not connected in OpenCode",
          fixCommand: "opencode auth login",
        },
      }),
    ).toEqual({
      ready: false,
      reason: "openai is not connected in OpenCode",
      detail: null,
      command: "opencode auth login",
    });
  });

  it("leaves a model with no unavailable block ready", () => {
    expect(modelAvailability({})).toEqual({
      ready: true,
      reason: null,
      detail: null,
      command: null,
    });
    expect(modelAvailability(undefined)).toEqual({
      ready: true,
      reason: null,
      detail: null,
      command: null,
    });
  });
});
