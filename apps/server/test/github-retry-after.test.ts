import { describe, expect, it } from "vitest";
import { GithubRateLimitError, toGithubError } from "../src/services/github/client";

function mapped(status: number, headers: Record<string, string>) {
  const before = Date.now();
  const error = toGithubError(
    Object.assign(new Error("Too many requests"), {
      status,
      response: { headers, data: { message: "Too many requests" } },
    }),
  );
  return { error, before, after: Date.now() };
}

describe("GitHub retry-after bounds", () => {
  it.each([
    ["30", 30_000],
    ["99999999", 15 * 60_000],
    ["0", 1_000],
    ["Infinity", 60_000],
    ["-5", 60_000],
    ["soon", 60_000],
  ])("bounds a 429's retry-after of %s to %i ms", (retryAfter, waitMs) => {
    const { error, before, after } = mapped(429, { "retry-after": retryAfter });
    expect(error).toBeInstanceOf(GithubRateLimitError);
    const { resetAt } = error as GithubRateLimitError;
    expect(resetAt).toBeGreaterThanOrEqual(before + waitMs);
    expect(resetAt).toBeLessThanOrEqual(after + waitMs);
  });
});
