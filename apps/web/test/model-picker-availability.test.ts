import type { SetupCheck } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  modelAvailability,
  providerAvailability,
} from "../src/components/composer/model-picker/logic";

/** A setup check with only the fields availability reads. */
function check(over: Partial<SetupCheck>): SetupCheck {
  return {
    id: "opencode",
    label: "OpenCode",
    state: "missing",
    installed: false,
    version: null,
    executablePath: null,
    loggedIn: null,
    authMethod: null,
    account: null,
    loginExpiresAt: null,
    message: "OpenCode is not installed",
    fix: null,
    durationMs: 0,
    ...over,
  } as SetupCheck;
}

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

  it("(a) a provider nowhere on any lookup path is accurately 'not installed'", () => {
    expect(providerAvailability("opencode", [check({})]).reason).toBe("Not installed");
    expect(providerAvailability("opencode", [check({})]).ready).toBe(false);
  });

  it("(b) a check that itself failed or timed out is unknown, never 'not installed'", () => {
    // The setup run timed out (wedged-but-alive tool, busy machine): it proved nothing
    // about presence, so the provider counts as ready and Retry stays offered.
    const timedOut = check({ state: "error", message: "Check failed: timed out after 20000ms" });
    expect(providerAvailability("opencode", [timedOut]).ready).toBe(true);
  });

  it("(c) a provider serving sessions is never 'not installed'", () => {
    expect(providerAvailability("opencode", [check({})], { serving: true }).ready).toBe(true);
    const broken = check({
      message: "OpenCode is installed but broken: `/bin/opencode` exited with code 1.",
      broken: [{ path: "/bin/opencode", reason: "exited with code 1 on `--version`" }],
    });
    expect(providerAvailability("opencode", [broken], { serving: true }).ready).toBe(true);
    // Serving does not hide a sign-in problem the running sessions don't have.
    const signedOut = check({
      installed: true,
      loggedIn: false,
      state: "missing",
      message: "OpenCode has no model provider.",
    });
    expect(providerAvailability("opencode", [signedOut], { serving: true }).ready).toBe(false);
  });

  it("leaves a free model with no unavailable block ready, and blocks paid or unknown ones", () => {
    expect(modelAvailability({ free: true })).toEqual({
      ready: true,
      reason: null,
      detail: null,
      command: null,
    });
    // Unknown free status is blocked, never assumed free (the owner's free-models-only rule).
    expect(modelAvailability(undefined)).toMatchObject({ ready: false });
    expect(modelAvailability({})).toMatchObject({ ready: false });
    expect(modelAvailability({ free: false })).toMatchObject({
      ready: false,
      reason: expect.stringContaining("free"),
    });
  });
});
