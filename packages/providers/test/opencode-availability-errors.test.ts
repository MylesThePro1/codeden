import { describe, expect, it } from "vitest";
import { classifyResult } from "../src/claude/errors";
import { codeForHttpStatus } from "../src/image/errors";
import { authFromProbe } from "../src/opencode/detect";
import { classifyOpenCodeError, failure } from "../src/opencode/errors";
import { openCodeModelList } from "../src/opencode/models";

// #61: only Anthropic connected — OpenCode models under other sub-providers exist in the
// catalog but cannot run until their credential is connected.
describe("OpenCode per-sub-provider availability (#61)", () => {
  it("authFromProbe with only anthropic connected names just anthropic", () => {
    expect(authFromProbe({ providers: [{ id: "anthropic" }], connected: ["anthropic"] })).toEqual({
      loggedIn: true,
      authMethod: "credentials",
      account: "anthropic",
      connectedSubProviders: ["anthropic"],
    });
  });

  it("marks models under unconnected sub-providers unavailable with the login fix", () => {
    const list = openCodeModelList(
      [
        { id: "gpt-6.1-terra-healthcare", providerID: "openai", name: "GPT-6.1 Terra Healthcare" },
        { id: "claude-opus-5-5", providerID: "anthropic", name: "Claude Opus 5.5" },
        { id: "gemini-2.5-pro", providerID: "google", name: "Gemini 2.5 Pro" },
        { id: "free-model", providerID: "opencode", name: "Free" },
      ],
      [
        { id: "anthropic", name: "Anthropic" },
        { id: "google", name: "Google" },
      ],
      { id: "claude-opus-5-5", providerID: "anthropic" },
      ["anthropic"],
    );
    const byId = new Map(list.map((m) => [m.id, m]));
    // Connected credential and env/config providers stay usable.
    expect(byId.get("anthropic/claude-opus-5-5")?.unavailable).toBeUndefined();
    expect(byId.get("google/gemini-2.5-pro")?.unavailable).toBeUndefined();
    // No credential, env or config entry for openai (or the free tier here): unavailable.
    expect(byId.get("openai/gpt-6.1-terra-healthcare")?.unavailable).toEqual({
      reason: "openai is not connected in OpenCode",
      fixCommand: "opencode auth login",
    });
    expect(byId.get("opencode/free-model")?.unavailable?.fixCommand).toBe("opencode auth login");
  });

  it("keeps free-tier models usable when the free provider is listed", () => {
    const list = openCodeModelList(
      [{ id: "free-model", providerID: "opencode", name: "Free" }],
      [{ id: "opencode", name: "OpenCode" }],
      null,
      [],
    );
    expect(list[0]?.unavailable).toBeUndefined();
  });

  it("without a connected list, listed providers stay usable (legacy callers)", () => {
    const list = openCodeModelList(
      [{ id: "gpt-5.5", providerID: "openai", name: "GPT-5.5" }],
      [{ id: "openai", name: "OpenAI" }],
      null,
    );
    expect(list[0]?.unavailable).toBeUndefined();
  });
});

// #62: a 403 that denies model access is not a missing sign-in; re-running the login
// command cannot fix it. Bare 401/unauthorized stays `auth`.
describe("403 model-access failures are not sign-in failures (#62)", () => {
  it("classifies HTTP 403 model-not-allowed as fatal, not auth", () => {
    expect(
      classifyOpenCodeError({
        type: "server_error",
        message: "HTTP 403: model not allowed for this key",
        status: 403,
      }),
    ).toEqual({ kind: "fatal" });
    expect(
      classifyOpenCodeError({ type: "server_error", message: "Request failed: 403 Forbidden" }),
    ).toEqual({ kind: "fatal" });
  });

  it("keeps bare 401 and credential wording as auth", () => {
    expect(classifyOpenCodeError({ type: "server_error", message: "Request failed: 401" })).toEqual(
      { kind: "auth" },
    );
    expect(
      classifyOpenCodeError({ type: "provider.auth", message: "Invalid API key", status: 401 }),
    ).toEqual({ kind: "auth" });
    expect(
      classifyOpenCodeError({ type: "provider.auth", message: "Invalid API key", status: 403 }),
    ).toEqual({ kind: "auth" });
  });

  it("gives access-denied guidance that naming the login command will not fix it", () => {
    const outcome = failure({
      type: "server_error",
      message: "HTTP 403: model not allowed for this key",
      status: 403,
    });
    expect(outcome).toMatchObject({ type: "failed", kind: "fatal" });
    if (outcome.type === "failed") {
      expect(outcome.message).toContain("does not have access to this model");
      expect(outcome.message).toContain("opencode auth login");
      expect(outcome.message).toContain("will not fix");
    }
  });

  it("shares the distinction with the Claude and image classifiers", () => {
    expect(
      classifyResult(
        { api_error_status: 403, result: "403 permission_error: model not allowed" },
        {},
      ),
    ).toBe("fatal");
    expect(classifyResult({ api_error_status: 401, result: "unauthorized" }, {})).toBe("auth");
    expect(codeForHttpStatus(403, '{"error":{"message":"model not allowed for this key"}}')).toBe(
      "forbidden",
    );
    expect(codeForHttpStatus(403, '{"error":{"message":"Invalid API key"}}')).toBe("auth");
    expect(codeForHttpStatus(401, '{"error":{"message":"unauthorized"}}')).toBe("auth");
  });
});
