import { ModelInfo, type ProviderInfo } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { factoryModelWarning } from "../src/components/factory/model-warning";

/** Only the fields the warning reads; the rest of ProviderInfo is not its business. */
const provider = (models: ProviderInfo["models"]) =>
  ({ id: "opencode", displayName: "OpenCode", models }) as unknown as ProviderInfo;

const live = ModelInfo.parse({ id: "live", label: "Live" });

describe("Settings → Factory model warning", () => {
  it("flags a saved model the provider no longer lists", () => {
    expect(factoryModelWarning(provider([live]), "dead-model")).toContain(
      'doesn\'t list "dead-model"',
    );
  });

  it("does not flag a custom model the user added, or an available one", () => {
    expect(factoryModelWarning(provider([live]), "dead-model", ["dead-model"])).toBeNull();
    expect(factoryModelWarning(provider([live]), "live")).toBeNull();
    // Nothing listed yet (the runner still loading): nothing to judge.
    expect(factoryModelWarning(provider([]), "dead-model")).toBeNull();
  });

  it("flags a listed model that can't run now, with its fix", () => {
    const blocked = ModelInfo.parse({
      id: "blocked",
      label: "Blocked",
      unavailable: {
        reason: "OpenAI is not connected in OpenCode",
        fixCommand: "opencode auth login",
      },
    });
    expect(factoryModelWarning(provider([blocked]), "blocked")).toBe(
      "Blocked can't run now: OpenAI is not connected in OpenCode (run opencode auth login).",
    );
  });
});
