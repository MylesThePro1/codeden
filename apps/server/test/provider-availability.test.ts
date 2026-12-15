import type { Session } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ProviderAvailability, type ProviderCause } from "../src/services/factory/availability";
import { providerFailure } from "../src/services/factory/provider-failure";

const now = Date.parse("2026-12-13T12:00:00.000Z");
const until = (ms: number) => new Date(now + ms).toISOString();

const availability = (clock: () => number) =>
  new ProviderAvailability({
    runner: { isConnected: () => false } as never,
    now: () => new Date(clock()),
  });

/** The cause `providerFailure` reads from a session whose last turn failed with `kind`. */
function failedSession(model: string | null, kind: string): ProviderCause {
  const s = { id: "s1", status: "idle", provider: "opencode", model } as Session;
  const repo = {
    rootTurnIds: () => ["u1"],
    turn: () => ({ status: "failed", error: { kind, message: "failed" } }),
  } as never;
  const cause = providerFailure(repo, { find: () => undefined } as never, s);
  if (!cause) throw new Error("no provider failure");
  return cause;
}

describe("ProviderAvailability per model", () => {
  it("backs off one model without blocking the others or the provider", () => {
    let clock = now;
    const a = availability(() => clock);
    a.markFailed("opencode", "at its usage limit", until(60_000), false, "opencode/x");
    expect(a.unavailable("opencode", { model: "opencode/x" })).toMatchObject({
      reason: "at its usage limit",
    });
    expect(a.unavailable("opencode", { model: "opencode-go/x" })).toBeNull();
    expect(a.unavailable("opencode")).toBeNull();
    // Past its reset, the back-off is cleared.
    clock = now + 61_000;
    expect(a.unavailable("opencode", { model: "opencode/x" })).toBeNull();
  });

  it("treats an unavailable model endpoint as that model's failure, not the provider's", () => {
    expect(failedSession("opencode-go/muse-ember-1.1-free", "endpoint_unavailable")).toEqual({
      reason: "endpoint unavailable",
      until: null,
      model: "opencode-go/muse-ember-1.1-free",
    });
  });

  it("scopes a sign-in failure to the model's sub-provider, not the whole provider", () => {
    const clock = now;
    const a = availability(() => clock);
    // An OpenCode model names its credential's owner: "openai/gpt-…" needs OpenAI's login,
    // while "anthropic/…" models keep working on theirs.
    a.markFailed("opencode", "not signed in", until(60_000), true, "openai");
    expect(a.unavailable("opencode", { model: "openai/gpt-6.1-terra-healthcare" })?.reason).toBe(
      "not signed in",
    );
    expect(a.unavailable("opencode", { model: "openai/gpt-other" })?.reason).toBe("not signed in");
    expect(a.unavailable("opencode", { model: "anthropic/claude" })).toBeNull();
    expect(a.unavailable("opencode")).toBeNull();
  });

  it("keeps a sign-in failure provider-wide when the model names no sub-provider", () => {
    expect(failedSession("gpt-5.5", "auth")).toMatchObject({
      reason: "not signed in",
      model: null,
    });
    expect(failedSession(null, "auth")).toMatchObject({ reason: "not signed in", model: null });
  });

  it("scopes a sign-in failure to the sub-provider a slash model names", () => {
    expect(failedSession("openai/gpt-6.1-terra-healthcare", "auth")).toMatchObject({
      reason: "not signed in",
      signin: true,
      model: "openai",
    });
  });

  it("keeps a provider-wide back-off covering every model", () => {
    const clock = now;
    const a = availability(() => clock);
    a.markFailed("opencode", "not signed in", until(60_000), true);
    expect(a.unavailable("opencode", { model: "opencode/x" })?.reason).toBe("not signed in");
    expect(a.unavailable("opencode", { model: "opencode-go/x" })?.reason).toBe("not signed in");
    // A person retrying ends a sign-in back-off for the whole provider.
    a.recheck("opencode");
    expect(a.unavailable("opencode", { model: "opencode/x" })).toBeNull();
  });
});
