import { Settings } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  ProviderUtilityService,
  UTILITY_PAUSE_AFTER,
  UTILITY_PAUSE_MS,
} from "../src/services/utility";

/** A utility service over one provider whose jobs fail while `failing` says so. */
function setup(
  failing: (call: number) => boolean = () => false,
  busy: () => boolean = () => false,
) {
  let calls = 0;
  let at = 1_000_000;
  const warnings: string[] = [];
  const service = new ProviderUtilityService({
    settings: () => Settings.parse({}),
    oneShot: {
      oneShot: async () => {
        calls++;
        if (failing(calls)) throw new Error("Model not found");
        return "answer";
      },
      available: () => ["opencode"],
      freeModel: (_providerId, wanted) => wanted ?? "opencode/free-1",
    },
    busy,
    warn: (message) => warnings.push(message),
    now: () => at,
  });
  return {
    service,
    calls: () => calls,
    warnings,
    advance: (ms: number) => {
      at += ms;
    },
  };
}

describe("ProviderUtilityService", () => {
  it("pauses after repeated failures with one notice, and tries again later", async () => {
    const env = setup(() => true);
    for (let i = 0; i < 6; i++) expect(await env.service.complete("job", "s", "p")).toBeNull();
    // The three failures open the pause; the next jobs do not even try.
    expect(env.calls()).toBe(UTILITY_PAUSE_AFTER);
    expect(env.warnings.filter((w) => w.includes("pausing"))).toHaveLength(1);
    env.advance(UTILITY_PAUSE_MS);
    await env.service.complete("job", "s", "p");
    expect(env.calls()).toBe(UTILITY_PAUSE_AFTER + 1);
  });

  it("a success in between keeps the utility model running", async () => {
    // Fail, fail, answer, fail, fail: never three in a row.
    const env = setup((call) => call !== 3);
    for (let i = 0; i < 5; i++) await env.service.complete("job", "s", "p");
    expect(env.calls()).toBe(5);
    expect(env.warnings.filter((w) => w.includes("pausing"))).toHaveLength(0);
  });

  it("never calls a provider the gate refuses, and falls through to the next", async () => {
    const called: string[] = [];
    const service = new ProviderUtilityService({
      settings: () => Settings.parse({}),
      oneShot: {
        oneShot: async (providerId) => {
          called.push(providerId);
          return "answer";
        },
        available: () => ["claude", "opencode"],
        freeModel: (providerId, wanted) =>
          providerId === "opencode" ? (wanted ?? "opencode/free-1") : null,
      },
      warn: () => undefined,
    });
    // The goal verifier's data-policy gate (#85): claude is refused, opencode answers.
    const gated = await service.complete("goal verifier", "s", "p", {
      gate: (providerId) => providerId !== "claude",
    });
    expect(gated).toBe("answer");
    expect(called).toEqual(["opencode"]);
    // Refusing every candidate calls nobody.
    called.length = 0;
    expect(await service.complete("goal verifier", "s", "p", { gate: () => false })).toBeNull();
    expect(called).toEqual([]);
  });

  it("skips titles and follow-up suggestions while the machine is busy", async () => {
    let busy = true;
    const env = setup(undefined, () => busy);
    const ctx = { firstMessage: "hello", finalMessage: "done" } as never;
    expect(await env.service.sessionTitle(ctx)).toBeNull();
    expect(await env.service.suggestFollowups(ctx)).toBeNull();
    expect(env.calls()).toBe(0);
    // Free again: the side jobs run.
    busy = false;
    expect(await env.service.sessionTitle(ctx)).toBe("answer");
  });
});
