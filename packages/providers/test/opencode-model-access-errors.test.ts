import { describe, expect, it } from "vitest";
import { classifyResult } from "../src/claude/errors";
import { classifyOpenCodeError, failure } from "../src/opencode/errors";

/**
 * Issue #62: a 403 that says the account or key may not use the model was classified as
 * `auth`, so the factory raised "OpenCode isn't signed in: run `opencode auth login`" and kept
 * the provider backed off until a login change - which never fixes a model-access refusal.
 */
describe("model-access errors", () => {
  it("doesn't call a 403 model-access refusal a sign-in problem", () => {
    const error = {
      type: "provider.error",
      message: "HTTP 403: model not allowed for this key",
      status: 403,
    };
    expect(classifyOpenCodeError(error)).toEqual({ kind: "fatal" });
    // The message says what to do instead of suggesting a login.
    expect(failure(error)).toMatchObject({ message: expect.stringMatching(/pick another model/) });
  });

  it("applies the same distinction to Claude's result", () => {
    expect(
      classifyResult(
        { api_error_status: 403, result: "Your account does not have access to this model" },
        {},
      ),
    ).toBe("fatal");
  });

  it("still calls missing or invalid credentials a sign-in problem", () => {
    expect(
      classifyOpenCodeError({ type: "provider.auth", message: "Request failed: 401" }),
    ).toEqual({ kind: "auth" });
    expect(
      classifyOpenCodeError({ type: "provider.auth", message: "Invalid API key", status: 403 }),
    ).toEqual({ kind: "auth" });
    expect(classifyOpenCodeError({ type: "unknown", message: "unauthorized" })).toEqual({
      kind: "auth",
    });
    // A bare 403 says nothing about what was refused: signing in is still what the user can try.
    expect(classifyOpenCodeError({ type: "server_error", message: "HTTP 403" })).toEqual({
      kind: "auth",
    });
    expect(classifyOpenCodeError({ type: "provider.auth", message: "boom" })).toEqual({
      kind: "auth",
    });
    expect(classifyResult({ api_error_status: 401 }, {})).toBe("auth");
    expect(classifyResult({ api_error_status: 403, result: "invalid api key" }, {})).toBe("auth");
    expect(classifyResult({ api_error_status: 403 }, {})).toBe("auth");
  });
});
