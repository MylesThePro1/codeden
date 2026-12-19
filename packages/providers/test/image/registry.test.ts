import { describe, expect, it } from "vitest";
import { chooseImageEngine } from "../../src/image/registry";
import type { ImageEngine, ImageEngineAvailability, ImageEngineId } from "../../src/image/types";

function engine(id: ImageEngineId, requiresApiKey: boolean): ImageEngine {
  return {
    id,
    label: id,
    capabilities: { referenceImages: false, exactSize: false, requiresApiKey },
    defaultModel: "",
    detect: async () => ({ available: false }),
    generate: async () => {
      throw new Error("not used");
    },
  };
}

const engines = [engine("codex", false), engine("gemini", true), engine("openai", true)];

const availability = (entries: Partial<Record<ImageEngineId, ImageEngineAvailability>>) =>
  new Map(Object.entries(entries) as [ImageEngineId, ImageEngineAvailability][]);

describe("chooseImageEngine", () => {
  it("never uses an explicit engine that is unavailable, and keeps its reason", () => {
    const pick = chooseImageEngine(
      "gemini",
      engines,
      availability({ gemini: { available: false, reason: "No Google AI API key is configured." } }),
    );
    expect(pick).toEqual({ engine: null, reason: "No Google AI API key is configured." });
  });

  it("prefers a login engine over API-key engines under auto", () => {
    const pick = chooseImageEngine(
      "auto",
      engines,
      availability({ codex: { available: true }, gemini: { available: true } }),
    );
    expect(pick.engine?.id).toBe("codex");
  });

  it("reports every engine's reason when auto finds none", () => {
    const pick = chooseImageEngine(
      "auto",
      engines,
      availability({
        codex: { available: false, reason: "Codex is not logged in." },
        gemini: { available: false, reason: "No Google AI API key is configured." },
        openai: { available: false, reason: "No OpenAI API key is configured." },
      }),
    );
    expect(pick.engine).toBeNull();
    if (pick.engine) throw new Error("expected no engine");
    expect(pick.reason).toMatch(/Codex is not logged in/);
    expect(pick.reason).toMatch(/Google AI API key/);
  });
});
