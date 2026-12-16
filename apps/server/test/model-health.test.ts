import { describe, expect, it } from "vitest";
import {
  HEALTH_BASE_COOLDOWN_MS,
  HEALTH_MAX_COOLDOWN_MS,
  healthCooldownMs,
  ModelHealth,
  type ModelHealthRecord,
} from "../src/services/orchestration/model-health";

const now = Date.parse("2026-12-13T12:00:00.000Z");
const later = (ms: number) => new Date(now + ms).toISOString();
const target = { provider: "opencode", model: "a" };

/** An in-memory store, shared between two registries to stand in for a restart. */
function fakeStore() {
  const rows = new Map<string, ModelHealthRecord>();
  return {
    rows,
    store: {
      all: () => [...rows.values()],
      put: (record: ModelHealthRecord) => {
        rows.set(`${record.provider}::${record.model ?? ""}`, record);
      },
    },
  };
}

describe("ModelHealth cooldowns", () => {
  it("doubles per consecutive failure and caps (no hammering a dead endpoint)", () => {
    expect(healthCooldownMs(1)).toBe(HEALTH_BASE_COOLDOWN_MS);
    expect(healthCooldownMs(2)).toBe(HEALTH_BASE_COOLDOWN_MS * 2);
    expect(healthCooldownMs(3)).toBe(HEALTH_BASE_COOLDOWN_MS * 4);
    expect(healthCooldownMs(50)).toBe(HEALTH_MAX_COOLDOWN_MS);
  });

  it("benches on the switching failure, suspects on a bounded retry, and prefers a later reset", () => {
    const health = new ModelHealth({ now: () => now });
    const suspect = health.recordFailure(target, { bench: false, reason: "endpoint unavailable" });
    expect(suspect.state).toBe("suspect");
    expect(health.isBenched(target)).toBe(false);

    const benched = health.recordFailure(target, {
      bench: true,
      retryAt: new Date(now + 3_600_000).toISOString(),
      reason: "usage limit",
    });
    expect(benched.state).toBe("benched");
    // The second consecutive failure doubles the base cooldown, but the reset is later.
    expect(benched.benchedUntil).toBe(new Date(now + 3_600_000).toISOString());
    expect(health.isBenched(target, now + 3_599_999)).toBe(true);
    expect(health.isBenched(target, now + 3_600_000)).toBe(false);
  });

  it("a failed probe re-benches longer; a good probe clears the bench but keeps the streak", () => {
    let clock = now;
    const health = new ModelHealth({ now: () => clock });
    health.recordFailure(target, { bench: true, reason: "endpoint unavailable" });
    const firstUntil = health.get(target)?.benchedUntil;
    expect(firstUntil).toBe(new Date(now + HEALTH_BASE_COOLDOWN_MS).toISOString());

    clock = now + HEALTH_BASE_COOLDOWN_MS;
    expect(health.dueForProbe(clock).map((r) => r.model)).toEqual(["a"]);
    const failed = health.recordProbe(target, false);
    expect(failed.state).toBe("benched");
    expect(Date.parse(failed.benchedUntil ?? "")).toBe(clock + HEALTH_BASE_COOLDOWN_MS * 2);

    clock = Date.parse(failed.benchedUntil ?? "");
    const ok = health.recordProbe(target, true);
    expect(ok.state).toBe("healthy");
    expect(ok.benchedUntil).toBeNull();
    expect(ok.lastProbeOk).toBe(true);
    // The streak survives a probe: only a real completed turn ends it.
    expect(ok.consecutiveFailures).toBe(2);
    const again = health.recordFailure(target, { bench: true, reason: "endpoint unavailable" });
    expect(again.consecutiveFailures).toBe(3);

    health.recordSuccess(target);
    expect(health.get(target)).toMatchObject({ state: "healthy", consecutiveFailures: 0 });
  });

  it("persists across a restart and staggers the first probe of an expired bench", () => {
    const { store } = fakeStore();
    const first = new ModelHealth({ store, now: () => now });
    first.recordFailure(target, { bench: true, reason: "endpoint unavailable" });

    // Restarted while still benched: still benched, nothing due yet.
    const during = new ModelHealth({ store, now: () => now + 60_000 });
    expect(during.isBenched(target, now + 60_000)).toBe(true);
    expect(during.dueForProbe(now + 60_000)).toEqual([]);

    // Restarted after the bench expired during downtime: not probed at once, and not
    // selectable either while its stagger runs (#112 review).
    const after = new ModelHealth({ store, now: () => now + 3_600_000 });
    expect(after.isBenched(target, now + 3_600_000)).toBe(true);
    expect(after.isBenched(target, now + 3_600_000 + 30_000)).toBe(false);
    expect(after.dueForProbe(now + 3_600_000)).toEqual([]);
    expect(after.dueForProbe(now + 3_600_000 + 30_000).length).toBeLessThanOrEqual(1);
  });

  it("a failure revokes a good probe; only a newer good probe restores eligibility", () => {
    let clock = now;
    const health = new ModelHealth({ now: () => clock });
    health.recordFailure(target, { bench: true, reason: "endpoint unavailable" });
    clock = now + HEALTH_BASE_COOLDOWN_MS;
    health.recordProbe(target, true);
    expect(health.probeRecovered(target, clock)).toBe(true);

    // Suspect failure after the good probe: evidence revoked.
    clock += 1_000;
    health.recordFailure(target, { bench: false, reason: "endpoint unavailable" });
    expect(health.get(target)?.lastProbeOk).toBeNull();
    expect(health.probeRecovered(target, clock)).toBe(false);

    // Benching failure likewise.
    clock += 1_000;
    health.recordProbe(target, true);
    expect(health.probeRecovered(target, clock)).toBe(true);
    health.recordFailure(target, { bench: true, reason: "usage limit" });
    expect(health.get(target)?.lastProbeOk).toBeNull();
    expect(health.probeRecovered(target, clock)).toBe(false);

    // A newer good probe (after the failure) restores it.
    clock += 1_000;
    health.recordProbe(target, true);
    expect(health.probeRecovered(target, clock)).toBe(true);
  });

  it("probe ordering refuses persisted rows whose good probe predates the last failure", () => {
    const rows: ModelHealthRecord[] = [
      {
        provider: "opencode",
        model: "a",
        state: "healthy",
        benchedUntil: null,
        consecutiveFailures: 1,
        lastFailureAt: later(60_000),
        lastProbeAt: later(0),
        lastProbeOk: true,
        reason: "probe succeeded",
        updatedAt: later(60_000),
      },
    ];
    const health = new ModelHealth({
      now: () => now + 120_000,
      store: { all: () => rows, put: () => {} },
    });
    expect(health.probeRecovered(target, now + 120_000)).toBe(false);
  });

  it("after a restart an expired bench still counts as benched during its stagger", () => {
    const { store } = fakeStore();
    const first = new ModelHealth({ store, now: () => now });
    first.recordFailure(target, { bench: true, reason: "endpoint unavailable" });
    const restarted = new ModelHealth({ store, now: () => now + 3_600_000 });
    expect(restarted.isBenched(target, now + 3_600_000)).toBe(true);
    expect(restarted.isBenched(target, now + 3_600_000 + 30_000)).toBe(false);
  });

  it("never-failed targets are unknown and assumed usable", () => {
    const health = new ModelHealth({ now: () => now });
    expect(health.get(target)).toBeUndefined();
    expect(health.isBenched(target)).toBe(false);
    expect(health.dueForProbe()).toEqual([]);
    health.recordSuccess(target);
    expect(health.get(target)).toBeUndefined();
  });
});
