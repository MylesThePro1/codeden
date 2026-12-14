import { describe, expect, it } from "vitest";
import { classifyOpenCodeError, failure } from "../src/opencode/errors";

/**
 * Issues #2 and #39: the two reported free models died with the same upstream endpoint
 * error. Classifying it as an ordinary transient failure retried the same dead endpoint
 * forever; it is per model and must reach CodeDen's bounded failover.
 */
describe("OpenCode endpoint-unavailable errors", () => {
  for (const model of ["opencode-go/muse-ember-1.1-free", "opencode-go/subq-savant-1.4-free"]) {
    it(`classifies the reported server_error on ${model}`, () => {
      const error = {
        type: "server_error",
        message: "server_error: Upstream request failed: Endpoint is unavailable.",
      };
      expect(classifyOpenCodeError(error)).toEqual({ kind: "endpoint_unavailable" });
      expect(failure(error)).toMatchObject({
        type: "failed",
        kind: "endpoint_unavailable",
        code: "opencode_server_error",
        message: "server_error: Upstream request failed: Endpoint is unavailable.",
      });
    });
  }

  it("still classifies auth, quota and ordinary overload failures distinctly", () => {
    expect(classifyOpenCodeError({ type: "server_error", message: "Request failed: 401" })).toEqual(
      {
        kind: "auth",
      },
    );
    expect(
      classifyOpenCodeError({
        type: "server_error",
        message: "Request failed: 429 quota exceeded",
      }),
    ).toMatchObject({ kind: "usage_limit" });
    expect(classifyOpenCodeError({ type: "server_error", message: "overloaded" })).toEqual({
      kind: "transient",
    });
  });
});
