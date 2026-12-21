import { defaultSettings, type Settings, type Usage } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { compactBeforeRound } from "../src/services/factory/scout-compact";
import { overLimit, overThreshold, planAutoCompact } from "../src/services/sessions/auto-compact";
import { sampleSession } from "./helpers";
import { type ChecksEnv, createChecksEnv, until, user, wait } from "./support/checks-env";

/**
 * User auto-compaction (#90) over the scripted Fake runner: `session.compact` commands are the
 * observable, and the compaction turns they start complete through the same script.
 */
let env: ChecksEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

type AutoCompactSettings = Settings["sessions"]["autoCompact"];
/** The auto-compact settings with `over` on top of the defaults. */
const ac = (over: Partial<AutoCompactSettings>): AutoCompactSettings => ({
  ...defaultSettings().sessions.autoCompact,
  ...over,
});

function start(over: Partial<AutoCompactSettings>): ChecksEnv {
  const base = defaultSettings();
  const settings: Settings = {
    ...base,
    sessions: { ...base.sessions, autoCompact: ac(over) },
  };
  env = createChecksEnv({
    settings: () => settings,
    autoCompact: { idleMs: () => 30, recheckMs: 10 },
  });
  return env;
}

const compactions = (e: ChecksEnv) => e.calls.filter((c) => c.name === "session.compact");
const usageAt = (contextTokens: number, contextWindow?: number): Usage => ({
  contextTokens,
  ...(contextWindow !== undefined ? { contextWindow } : {}),
});
const workTurn = (e: ChecksEnv, id: string, usage: Usage) =>
  e.turn(id, user("hello"), "complete", undefined, usage);

describe("auto-compact threshold", () => {
  it("compacts once when a turn crosses the threshold, and not below it", async () => {
    const e = start({ thresholdPercent: 70, idleMinutes: null });
    const id = e.newSession(null);

    workTurn(e, id, usageAt(500, 1000));
    await wait(150);
    expect(compactions(e)).toHaveLength(0);

    workTurn(e, id, usageAt(800, 1000));
    await until(() => compactions(e).length === 1);

    // The compaction turn completes with the context still reported over the threshold (the
    // script reports no smaller size): it must not set another compaction off.
    await wait(150);
    expect(compactions(e)).toHaveLength(1);
  });

  it("never compacts while the threshold is unset (the provider default)", async () => {
    const e = start({ thresholdPercent: null, idleMinutes: null });
    const id = e.newSession(null);

    workTurn(e, id, usageAt(950, 1000));
    workTurn(e, id, usageAt(999, 1000));
    await wait(200);
    expect(compactions(e)).toHaveLength(0);
  });

  it("never compacts on a share of a window the provider did not report", async () => {
    const e = start({ thresholdPercent: 70, idleMinutes: null });
    const id = e.newSession(null);

    workTurn(e, id, usageAt(950));
    await wait(150);
    expect(compactions(e)).toHaveLength(0);
  });
});

describe("auto-compact idle", () => {
  it("compacts only after the idle wait, and only once", async () => {
    const e = start({ thresholdPercent: null, idleMinutes: 5 });
    const id = e.newSession(null);

    workTurn(e, id, usageAt(200, 1000));
    await wait(10);
    expect(compactions(e)).toHaveLength(0);

    await until(() => compactions(e).length === 1);
    await wait(150);
    expect(compactions(e)).toHaveLength(1);
  });

  it("never compacts an idle session below a set threshold", async () => {
    const e = start({ thresholdPercent: 90, idleMinutes: 5 });
    const id = e.newSession(null);

    workTurn(e, id, usageAt(500, 1000));
    await wait(200);
    expect(compactions(e)).toHaveLength(0);
  });

  it("never compacts an idle session while idle compaction is off", async () => {
    const e = start({ thresholdPercent: 90, idleMinutes: null });
    const id = e.newSession(null);

    // Over the threshold the turn itself compacts (covered above); under it, sitting idle
    // afterwards changes nothing when the idle wait is off.
    workTurn(e, id, usageAt(500, 1000));
    await wait(150);
    expect(e.autoCompact.pending()).not.toContain(id);
    expect(compactions(e)).toHaveLength(0);
  });
});

describe("overThreshold", () => {
  it("matches at the boundary share and never without both figures", () => {
    expect(overThreshold(usageAt(700, 1000), 70)).toBe(true);
    expect(overThreshold(usageAt(699, 1000), 70)).toBe(false);
    expect(overThreshold(usageAt(1000, 1000), null)).toBe(false);
    expect(overThreshold(usageAt(1000), 70)).toBe(false);
    expect(overThreshold(null, 70)).toBe(false);
    expect(overThreshold(undefined, 70)).toBe(false);
  });
});

describe("planAutoCompact", () => {
  const idle = {
    ...sampleSession,
    status: "idle" as const,
    rootThreadId: "t-root",
    resumeToken: "r",
  };
  const lastTurn = {
    id: "u1",
    threadId: "t-root",
    sessionId: "s1",
    status: "completed" as const,
    startedAt: "2026-11-07T10:00:00.000Z",
    completedAt: "2026-11-07T10:01:00.000Z",
    error: null,
  };
  const over = usageAt(800, 1000);

  it("disables both triggers by default", () => {
    for (const trigger of ["threshold", "idle"] as const) {
      expect(
        planAutoCompact({
          session: idle,
          usage: over,
          lastTurn,
          autoCompact: ac({ thresholdPercent: null, idleMinutes: null }),
          trigger,
        }).action,
      ).toBe("none");
    }
  });

  it("compacts a completed work turn over the threshold, and idle at any size without one", () => {
    expect(
      planAutoCompact({
        session: idle,
        usage: over,
        lastTurn,
        autoCompact: ac({ thresholdPercent: 70, idleMinutes: null }),
        trigger: "threshold",
      }),
    ).toEqual({ action: "compact", turnId: "u1" });
    expect(
      planAutoCompact({
        session: idle,
        usage: usageAt(10, 1000),
        lastTurn,
        autoCompact: ac({ thresholdPercent: null, idleMinutes: 60 }),
        trigger: "idle",
      }),
    ).toEqual({ action: "compact", turnId: "u1" });
  });

  it("never re-compacts after a compaction, a running session, or an unreported context", () => {
    const off = ac({ thresholdPercent: 70, idleMinutes: 60 });
    expect(
      planAutoCompact({
        session: idle,
        usage: over,
        lastTurn: { ...lastTurn, kind: "compact" as const },
        autoCompact: off,
        trigger: "idle",
      }).action,
    ).toBe("none");
    expect(
      planAutoCompact({
        session: { ...idle, status: "running" },
        usage: over,
        lastTurn,
        autoCompact: off,
        trigger: "threshold",
      }).action,
    ).toBe("none");
    expect(
      planAutoCompact({
        session: idle,
        usage: null,
        lastTurn,
        autoCompact: off,
        trigger: "threshold",
      }).action,
    ).toBe("none");
  });
});

describe("compactBeforeRound with a user threshold", () => {
  it("keeps the standing rule while no threshold is set", () => {
    expect(compactBeforeRound(usageAt(60_000, 200_000), null)).toBe(true);
    expect(compactBeforeRound(usageAt(59_999, 200_000), null)).toBe(false);
    // Half of a smaller window is the smaller bound.
    expect(compactBeforeRound(usageAt(50_000, 100_000), null)).toBe(true);
    expect(compactBeforeRound(usageAt(49_999, 100_000), null)).toBe(false);
    expect(compactBeforeRound(null, null)).toBe(false);
  });

  it("replaces the standing rule with the user's share when set", () => {
    // 150k of 200k compacted before under the standing rule; at 80% it waits.
    expect(compactBeforeRound(usageAt(150_000, 200_000), 80)).toBe(false);
    expect(compactBeforeRound(usageAt(160_000, 200_000), 80)).toBe(true);
    // No window reported: no share to judge, so no compaction before the round.
    expect(compactBeforeRound(usageAt(999_999), 80)).toBe(false);
  });
});

describe("auto-compact token caps", () => {
  const big = 4_194_304;
  const agent = { ...sampleSession, role: "agent" as const };
  const caps = ac({
    thresholdPercent: 50,
    roleMaxTokens: { orchestrator: 200_000, pm: 120_000, agent: 160_000 },
    largeContextMaxTokens: 3_000_000,
  });

  it("compacts at the role's cap long before half a multi-million window", () => {
    expect(overLimit(agent, usageAt(159_999, big), caps)).toBe(false);
    expect(overLimit(agent, usageAt(160_000, big), caps)).toBe(true);
    expect(overLimit({ ...agent, role: "pm" }, usageAt(120_000, big), caps)).toBe(true);
    // The share still applies on a small window.
    expect(overLimit(agent, usageAt(131_072, 262_144), caps)).toBe(true);
  });

  it("lets a large-context session grow to its own cap, ignoring the role's and the share", () => {
    const large = { ...agent, largeContext: true };
    expect(overLimit(large, usageAt(2_500_000, big), caps)).toBe(false);
    expect(overLimit(large, usageAt(3_000_000, big), caps)).toBe(true);
  });

  it("idle-compacts above the idle floor only, whatever the caps", () => {
    const lastTurn = {
      id: "u1",
      threadId: "t1",
      sessionId: "s1",
      kind: "work" as const,
      status: "completed" as const,
      startedAt: "2026-11-07T10:00:00.000Z",
      completedAt: "2026-11-07T10:01:00.000Z",
      error: null,
    };
    const idle = {
      ...sampleSession,
      role: "pm" as const,
      status: "idle" as const,
      rootThreadId: "t1",
      resumeToken: "tok",
    };
    const settings = { ...caps, idleMinutes: 20, idleMinTokens: 60_000 };
    const plan = (tokens: number) =>
      planAutoCompact({
        session: idle,
        usage: usageAt(tokens, big),
        lastTurn,
        autoCompact: settings,
        trigger: "idle",
      }).action;
    expect(plan(59_999)).toBe("none");
    expect(plan(60_000)).toBe("compact");
  });
});
