import { describe, expect, it } from "vitest";
import { GeminiImageEngine } from "../../src/image/gemini";

describe("GeminiImageEngine detection", () => {
  it("is unavailable without a key, and says a Google sign-in is not one", async () => {
    const engine = new GeminiImageEngine({ apiKey: async () => undefined });
    const status = await engine.detect();
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/API key/);
    expect(status.reason).toMatch(/sign-in|subscription/);
  });

  it("is available with a key", async () => {
    const engine = new GeminiImageEngine({ apiKey: "test-key" });
    expect(await engine.detect()).toEqual({ available: true });
  });
});
