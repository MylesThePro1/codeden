import { describe, expect, it } from "vitest";
import { DailyControlSummary } from "../src/control";

const pr = { number: 12, url: "https://github.com/o/r/pull/12", state: "merged" as const };
const issue = { number: 33, url: "https://github.com/o/r/issues/33" };

describe("DailyControlSummary", () => {
  it("round-trips a day across projects, keeping merged and reverted work apart", () => {
    const summary = DailyControlSummary.parse({
      day: "2026-12-14",
      generatedAt: "2026-12-14T09:00:00.000Z",
      projects: [
        {
          projectId: "p1",
          projectName: "codeden",
          wentLive: [
            {
              source: "factory",
              title: "Ship the thing",
              issue: null,
              pr,
              sessionId: null,
              factoryItemId: "item-1",
              reverted: true,
            },
            {
              source: "session",
              title: "Fix the thing",
              issue,
              pr: { number: 13, url: "https://github.com/o/r/pull/13", state: "merged" as const },
              sessionId: "s1",
              factoryItemId: null,
              reverted: false,
            },
          ],
          stuck: [
            {
              source: "factory",
              title: "Blocked thing",
              reason: "Retry: stopped after 3 revise rounds (checks failing)",
              sessionId: "s2",
              factoryItemId: "item-2",
              inboxItemId: null,
              issue,
              pr,
            },
          ],
          needsAnswer: [
            {
              inboxItemId: "conflict:abc",
              kind: "conflict",
              title: "Already running: Ship the thing",
              sessionId: null,
              issue: null,
              pr: null,
            },
          ],
          counts: { wentLive: 2, stuck: 1, needsAnswer: 1 },
        },
      ],
    });
    expect(DailyControlSummary.parse(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
  });

  it("round-trips an empty day: no projects, nothing hidden", () => {
    const summary = DailyControlSummary.parse({
      day: "2026-12-14",
      generatedAt: "2026-12-14T09:00:00.000Z",
      projects: [],
    });
    expect(DailyControlSummary.parse(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
  });

  it("refuses a malformed day", () => {
    expect(() =>
      DailyControlSummary.parse({
        day: "14 Dec",
        generatedAt: "2026-12-14T09:00:00.000Z",
        projects: [],
      }),
    ).toThrow();
  });
});
