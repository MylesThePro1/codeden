import { describe, expect, it } from "vitest";
import { BUSY_IDLE_SHARE, maxWorkersForIdle } from "../vitest.workers.ts";

describe("maxWorkersForIdle", () => {
  it("leaves an idle machine's default worker count alone", () => {
    expect(BUSY_IDLE_SHARE).toBe(0.5);
    expect(maxWorkersForIdle(1, 12)).toBeUndefined();
    expect(maxWorkersForIdle(0.75, 12)).toBeUndefined();
    expect(maxWorkersForIdle(BUSY_IDLE_SHARE, 12)).toBeUndefined();
  });

  it("caps a busy machine at a quarter of the CPUs, at least two", () => {
    expect(maxWorkersForIdle(0.49, 12)).toBe(3);
    expect(maxWorkersForIdle(0.2, 8)).toBe(2);
    expect(maxWorkersForIdle(0, 4)).toBe(2);
    expect(maxWorkersForIdle(0.1, 2)).toBe(2);
  });

  it("gives every project the same cap for the same sample", () => {
    const projects = ["@codeden/contracts", "@codeden/desktop", "@codeden/server"];
    const caps = projects.map(() => maxWorkersForIdle(0.3, 12));
    expect(new Set(caps)).toEqual(new Set([3]));
  });
});
