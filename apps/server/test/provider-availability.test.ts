import type { Session } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ProviderAvailability } from "../src/services/factory/availability";
import { providerFailure } from "../src/services/factory/provider-failure";

const now = Date.parse("2026-12-13T12:00:00.000Z");
const until = (ms: number) => new Date(now + ms).toISOString();

const availability = (clock: () => number) =>
  new ProviderAvailability({
    runner: { isConnected: () => false } as never,
    now: () => new Date(clock()),
  });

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
    const s = {
      id: "s1",
      status: "idle",
      provider: "opencode",
      model: "opencode-go/muse-ember-1.1-free",
    } as Session;
    const repo = {
      rootTurnIds: () => ["u1"],
      turn: () => ({
        status: "failed",
        error: {
          kind: "endpoint_unavailable",
          message: "server_error: Upstream request failed: Endpoint is unavailable.",
        },
      }),
    } as never;
    expect(providerFailure(repo, { find: () => undefined } as never, s)).toEqual({
      reason: "endpoint unavailable",
      until: null,
      model: "opencode-go/muse-ember-1.1-free",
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
