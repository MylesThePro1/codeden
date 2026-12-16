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
