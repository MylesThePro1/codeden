import { MODEL_RETIRED_CODE } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { classifyAcpError, failedPrompt } from "../src/acp/errors";
import { failure } from "../src/opencode/errors";
import { failureOf } from "../src/pi/text";
import { isModelRetired } from "../src/util/model-gone";

/** What OpenCode Go answered on 2026-12-23, as Pi reported it. */
const SAVANT =
  'opencode-go API error (410): {"type":"ModelDeprecated","message":"Model subq-savant-1.4-free has been deprecated. Use subq-savant-1.5 instead."}';

describe("a retired model", () => {
  it("is a dead endpoint with its own code on Pi", () => {
    expect(failureOf(SAVANT)).toEqual({
      code: MODEL_RETIRED_CODE,
      message: SAVANT,
      kind: "endpoint_unavailable",
      retryable: false,
    });
  });

  it("is recognised on ACP agents and OpenCode too", () => {
    expect(failedPrompt(new Error(SAVANT), "Agent")).toMatchObject({
      kind: "endpoint_unavailable",
      code: MODEL_RETIRED_CODE,
    });
    expect(
      failure({
        type: "ModelDeprecated",
        message: "Model subq-savant-1.4-free has been deprecated.",
        status: 410,
      }),
    ).toMatchObject({ kind: "endpoint_unavailable", code: MODEL_RETIRED_CODE });
  });

  it.each([
    "The model `x-1` has been discontinued.",
    "Model x-1 is no longer available",
    "model x-1 was retired on 2026-12-23",
  ])("matches other services' wording: %s", (text) => {
    expect(isModelRetired(text)).toBe(true);
  });

  it.each([
    "Model x-1 is deprecated and will be removed on 2027-03-01",
    "The function foo has been deprecated",
    "503: Upstream request failed: Endpoint is unavailable.",
    "Model is overloaded, try again",
  ])("leaves a model that may still answer alone: %s", (text) => {
    expect(isModelRetired(text)).toBe(false);
  });
});

describe("a model endpoint that is down, on Pi", () => {
  it("switches models instead of counting as a passing error", () => {
    const message =
      '503: {"type":"server_error","message":"Upstream request failed: Endpoint is unavailable."}';
    expect(failureOf(message)).toMatchObject({ kind: "endpoint_unavailable", code: "turn_failed" });
  });

  it.each([
    '429: {"type":"server_error","message":"The inference service is overloaded. Please try again later."}',
    "This model is currently experiencing high demand. Spikes in demand are usually temporary.",
  ])("switches models when the model itself is overloaded: %s", (message) => {
    expect(failureOf(message)).toMatchObject({ kind: "endpoint_unavailable", code: "turn_failed" });
  });

  it("still reads limits, sign-in and other trouble as before", () => {
    expect(classifyAcpError(new Error("quota exceeded: endpoint is unavailable"))).toBe(
      "usage_limit",
    );
    expect(classifyAcpError(new Error("401 Unauthorized"))).toBe("auth");
    expect(classifyAcpError(new Error("server temporarily overloaded"))).toBe("transient");
  });
});

describe("OpenRouter's refusals on Pi", () => {
  it("counts the daily free allowance as a usage limit and a busy model as transient", () => {
    expect(
      failureOf(
        '429: {"message":"Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day","code":429}',
      ).kind,
    ).toBe("usage_limit");
    expect(
      failureOf(
        '429: {"message":"Provider returned error","code":429,"metadata":{"raw":"z-ai/glm-5.3:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits"}}',
      ).kind,
    ).toBe("transient");
  });
});
