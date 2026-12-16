import { describe, expect, it } from "vitest";
import { summarizeChecks } from "../src/services/github/graphql";

describe("summarizeChecks timing (#102)", () => {
  it("carries a check run's start and finish through", () => {
    const summary = summarizeChecks({
      state: "PENDING",
      contexts: {
        nodes: [
          {
            __typename: "CheckRun",
            name: "ci / e2e",
            status: "IN_PROGRESS",
            conclusion: null,
            detailsUrl: "https://ci/e2e",
            startedAt: "2026-11-07T10:00:00Z",
            completedAt: null,
          },
          {
            __typename: "CheckRun",
            name: "ci / unit",
            status: "COMPLETED",
            conclusion: "SUCCESS",
            detailsUrl: "https://ci/unit",
            startedAt: "2026-11-07T10:00:00Z",
            completedAt: "2026-11-07T10:05:00Z",
          },
          {
            __typename: "CheckRun",
            name: "preview / deploy",
            status: "QUEUED",
            conclusion: null,
            detailsUrl: null,
            startedAt: null,
            completedAt: null,
          },
        ],
      },
    });
    expect(summary.pending).toBe(2);
    expect(summary.checks).toEqual([
      {
        name: "ci / e2e",
        status: "in_progress",
        conclusion: null,
        url: "https://ci/e2e",
        startedAt: "2026-11-07T10:00:00Z",
        completedAt: null,
      },
      {
        name: "ci / unit",
        status: "completed",
        conclusion: "success",
        url: "https://ci/unit",
        startedAt: "2026-11-07T10:00:00Z",
        completedAt: "2026-11-07T10:05:00Z",
      },
      {
        name: "preview / deploy",
        status: "queued",
        conclusion: null,
        url: null,
        startedAt: null,
        completedAt: null,
      },
    ]);
  });

  it("keeps only the latest attempt of a re-run check, old slow replaced by new fast (#144 review)", () => {
    const summary = summarizeChecks({
      state: "SUCCESS",
      contexts: {
        nodes: [
          {
            __typename: "CheckRun",
            name: "ci",
            status: "COMPLETED",
            conclusion: "FAILURE",
            detailsUrl: "https://ci/old",
            startedAt: "2026-11-07T10:00:00Z",
            completedAt: "2026-11-07T10:30:00Z", // the slow attempt
          },
          {
            __typename: "CheckRun",
            name: "lint",
            status: "COMPLETED",
            conclusion: "SUCCESS",
            detailsUrl: "https://ci/lint",
            startedAt: "2026-11-07T10:00:00Z",
            completedAt: "2026-11-07T10:03:00Z",
          },
          {
            __typename: "CheckRun",
            name: "ci",
            status: "COMPLETED",
            conclusion: "SUCCESS",
            detailsUrl: "https://ci/new",
            startedAt: "2026-11-07T11:00:00Z",
            completedAt: "2026-11-07T11:05:00Z", // the re-run: fast, and passing
          },
        ],
      },
    });
    // One row for ci (the new attempt), so the total and counts follow the re-run.
    expect(summary.total).toBe(2);
    expect(summary.passed).toBe(2);
    expect(summary.failed).toBe(0);
    expect(summary.checks.map((c) => c.name)).toEqual(["ci", "lint"]);
    expect(summary.checks[0]).toMatchObject({
      status: "completed",
      conclusion: "success",
      url: "https://ci/new",
      startedAt: "2026-11-07T11:00:00Z",
      completedAt: "2026-11-07T11:05:00Z",
    });
  });

  it("lets a newer running attempt replace a completed one", () => {
    const summary = summarizeChecks({
      state: "PENDING",
      contexts: {
        nodes: [
          {
            __typename: "CheckRun",
            name: "ci",
            status: "COMPLETED",
            conclusion: "SUCCESS",
            detailsUrl: "https://ci/old",
            startedAt: "2026-11-07T10:00:00Z",
            completedAt: "2026-11-07T10:30:00Z",
          },
          {
            __typename: "CheckRun",
            name: "ci",
            status: "IN_PROGRESS",
            conclusion: null,
            detailsUrl: "https://ci/new",
            startedAt: "2026-11-07T11:00:00Z",
            completedAt: null,
          },
        ],
      },
    });
    expect(summary.checks).toEqual([
      {
        name: "ci",
        status: "in_progress",
        conclusion: null,
        url: "https://ci/new",
        startedAt: "2026-11-07T11:00:00Z",
        completedAt: null,
      },
    ]);
    expect(summary.pending).toBe(1);
    expect(summary.passed).toBe(0);
  });

  it("breaks a recency tie by state, then by rollup order", () => {
    const run = (status: string, conclusion: string | null, url: string) => ({
      __typename: "CheckRun" as const,
      name: "ci",
      status,
      conclusion,
      detailsUrl: url,
      startedAt: null,
      completedAt: null,
    });
    // No timing anywhere: completed outranks queued either way round.
    const queued = summarizeChecks({
      state: "PENDING",
      contexts: {
        nodes: [
          run("QUEUED", null, "https://ci/q"),
          run("COMPLETED", "SUCCESS", "https://ci/done"),
        ],
      },
    });
    expect(queued.checks[0]?.url).toBe("https://ci/done");
    const doneFirst = summarizeChecks({
      state: "PENDING",
      contexts: {
        nodes: [
          run("COMPLETED", "SUCCESS", "https://ci/done"),
          run("QUEUED", null, "https://ci/q"),
        ],
      },
    });
    expect(doneFirst.checks[0]?.url).toBe("https://ci/done");
    // Same state, same (missing) timing: the later entry wins.
    const later = summarizeChecks({
      state: "SUCCESS",
      contexts: {
        nodes: [
          run("COMPLETED", "FAILURE", "https://ci/first"),
          run("COMPLETED", "SUCCESS", "https://ci/second"),
        ],
      },
    });
    expect(later.checks[0]?.url).toBe("https://ci/second");
    expect(later.passed).toBe(1);
  });

  it("leaves commit statuses without timing, as GitHub reports none", () => {
    const summary = summarizeChecks({
      state: "PENDING",
      contexts: {
        nodes: [
          {
            __typename: "StatusContext",
            context: "ci/travis",
            state: "PENDING",
            targetUrl: "https://ci/status",
          },
        ],
      },
    });
    expect(summary.checks[0]).toEqual({
      name: "ci/travis",
      status: "pending",
      conclusion: null,
      url: "https://ci/status",
    });
    expect(summary.checks[0]?.startedAt).toBeUndefined();
  });
});
