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

  it("moves a Zen model refused while OpenCode Go is active off that model", () => {
    const error = {
      type: "provider.go_active",
      message: "OpenCode Go is active. Switch to an OpenCode Go model to keep going.",
    };
    expect(classifyOpenCodeError(error)).toEqual({ kind: "endpoint_unavailable" });
    expect(failure(error)).toMatchObject({
      kind: "endpoint_unavailable",
      code: "opencode_provider_go_active",
    });
  });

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
    // Endpoint wording on a quota error still waits for the reset (usage_limit first).
    expect(
      classifyOpenCodeError(
        {
          type: "server_error",
          message: "Upstream request failed: Endpoint is unavailable, quota exceeded",
          status: 429,
          retryAfterMs: 60_000,
        },
        Date.parse("2026-12-13T12:00:00.000Z"),
      ),
    ).toEqual({ kind: "usage_limit", retryAt: "2026-12-13T12:01:00.000Z" });
    // A generic upstream failure that is really a quota error keeps its reset time.
    expect(
      classifyOpenCodeError(
        {
          type: "server_error",
          message: "Upstream request failed: quota exceeded",
          status: 429,
          retryAfterMs: 60_000,
        },
        Date.parse("2026-12-13T12:00:00.000Z"),
      ),
    ).toEqual({ kind: "usage_limit", retryAt: "2026-12-13T12:01:00.000Z" });
    expect(classifyOpenCodeError({ type: "server_error", message: "overloaded" })).toEqual({
      kind: "transient",
    });
  });
});
