import type { GithubCheck, GithubChecksSummary } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { checkElapsedMs, slowestCheck, summaryLabel } from "@/lib/github-checks";

const NOW = Date.parse("2026-11-07T10:20:00.000Z");

function check(partial: Partial<GithubCheck>): GithubCheck {
  return {
    name: "ci",
    status: "completed",
    conclusion: "success",
    url: null,
    startedAt: "2026-11-07T10:00:00.000Z",
    completedAt: "2026-11-07T10:05:00.000Z",
    ...partial,
  };
}

describe("check timing (#102)", () => {
  it("measures a finished check from start to finish", () => {
    expect(checkElapsedMs(check({}), NOW)).toBe(5 * 60_000);
  });

  it("measures a running check up to now, and gives a queued one no time", () => {
    const running = check({ status: "in_progress", conclusion: null, completedAt: null });
    expect(checkElapsedMs(running, NOW)).toBe(20 * 60_000);
    const queued = check({
      status: "queued",
      conclusion: null,
      startedAt: null,
      completedAt: null,
    });
    expect(checkElapsedMs(queued, NOW)).toBeNull();
  });

  it("gives no time when timing is missing, invalid or backwards", () => {
    // Stored before timing was tracked.
    expect(checkElapsedMs(check({ startedAt: undefined, completedAt: undefined }), NOW)).toBeNull();
    // Finished, but its finish was never recorded.
    expect(checkElapsedMs(check({ completedAt: null }), NOW)).toBeNull();
    expect(checkElapsedMs(check({ startedAt: "not a time" }), NOW)).toBeNull();
    expect(checkElapsedMs(check({ completedAt: "2026-11-07T09:00:00.000Z" }), NOW)).toBeNull();
  });

  it("picks the longest-running check while any are going, else the slowest overall", () => {
    const done = check({ name: "ci / unit" }); // 5m, finished
    const running = check({
      name: "ci / e2e",
      status: "in_progress",
      conclusion: null,
      completedAt: null,
      startedAt: "2026-11-07T10:12:00.000Z", // 8m so far
    });
    const queued = check({
      name: "preview",
      status: "queued",
      conclusion: null,
      startedAt: null,
      completedAt: null,
    });
    expect(slowestCheck([done, queued, running], NOW)).toMatchObject({
      check: { name: "ci / e2e" },
      elapsedMs: 8 * 60_000,
      active: true,
    });
    expect(slowestCheck([done, queued], NOW)).toMatchObject({
      check: { name: "ci / unit" },
      elapsedMs: 5 * 60_000,
      active: false,
    });
    expect(slowestCheck([queued, check({ startedAt: undefined })], NOW)).toBeNull();
    expect(slowestCheck([], NOW)).toBeNull();
  });

  it("names the current attempt, not the superseded slow one a re-run replaced", () => {
    // summarizeChecks keeps only the latest attempt per name (#144 follow-up), so the
    // old 30m ci attempt never reaches this list; the re-run took 5m.
    const current = [
      check({
        name: "ci",
        startedAt: "2026-11-07T11:00:00.000Z",
        completedAt: "2026-11-07T11:05:00.000Z",
      }),
      check({
        name: "lint",
        startedAt: "2026-11-07T11:00:00.000Z",
        completedAt: "2026-11-07T11:03:00.000Z",
      }),
    ];
    const slowest = slowestCheck(current, NOW);
    expect(slowest?.check.name).toBe("ci");
    expect(slowest?.check.startedAt).toBe("2026-11-07T11:00:00.000Z");
    expect(slowest?.elapsedMs).toBe(5 * 60_000);
  });

  it("names the queued and running counts and the longest-running check in one line", () => {
    const summary: GithubChecksSummary = {
      state: "pending",
      total: 4,
      passed: 1,
      failed: 0,
      pending: 3,
      checks: [
        check({ name: "ci / unit" }),
        check({
          name: "ci / e2e",
          status: "in_progress",
          conclusion: null,
          completedAt: null,
          startedAt: "2026-11-07T10:10:00.000Z",
        }),
        check({
          name: "preview / deploy",
          status: "queued",
          conclusion: null,
          startedAt: null,
          completedAt: null,
        }),
        check({ name: "ci / lint", status: "in_progress", conclusion: null, completedAt: null }),
      ],
    };
    const label = summaryLabel(summary, NOW);
    expect(label).toContain("1/4 checks passed");
    expect(label).toContain("2 running");
    expect(label).toContain("1 queued");
    // lint started at 10:00 (20m), e2e at 10:10 (10m): lint is the longest-running.
    expect(label).toContain("longest running ci / lint (20m 0s)");
  });
});
