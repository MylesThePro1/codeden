import { describe, expect, it } from "vitest";
import { ModelInfo, modelUnavailable, ProviderStatus } from "../src";

function roundTrip<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  const first = schema.parse(value);
  const second = schema.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return second;
}

// #61: a model whose sub-provider has no connected credential carries why it can't run and
// the command that connects it; absent means available (or unknown), so older lists parse.
describe("per-model availability (#61)", () => {
  it("leaves a model available when no unavailable block was stated", () => {
    const model = ModelInfo.parse({ id: "anthropic/claude", label: "Claude", efforts: [] });
    expect(model.unavailable).toBeUndefined();
    expect(modelUnavailable(model)).toBeUndefined();
  });

  it("round-trips an unavailable model with its reason and fix command", () => {
    const model = roundTrip(ModelInfo, {
      id: "openai/gpt-6.1-terra-healthcare",
      label: "GPT-6.1 Terra Healthcare",
      efforts: [],
      unavailable: {
        reason: "OpenAI is not connected in OpenCode",
        fixCommand: "opencode auth login",
      },
    });
    expect(modelUnavailable(model)).toEqual({
      reason: "OpenAI is not connected in OpenCode",
      fixCommand: "opencode auth login",
    });
    expect(modelUnavailable(undefined)).toBeUndefined();
    expect(modelUnavailable(null)).toBeUndefined();
  });

  it("round-trips a provider status with its connected sub-providers and login fingerprint", () => {
    const status = roundTrip(ProviderStatus, {
      providerId: "opencode",
      installed: true,
      version: "2.2.7",
      executablePath: "/bin/opencode",
      loggedIn: true,
      authMethod: "credentials",
      account: "anthropic",
      loginExpiresAt: null,
      supported: true,
      issues: [],
      connectedSubProviders: ["anthropic"],
      loginFingerprint: "abc123",
      checkedAt: "2026-12-14T12:00:00.000Z",
    });
    expect(status.connectedSubProviders).toEqual(["anthropic"]);
    expect(status.loginFingerprint).toBe("abc123");
  });
});
