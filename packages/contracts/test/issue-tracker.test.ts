import { describe, expect, it } from "vitest";
import {
  noTrackerCapabilities,
  TrackerCapabilities,
  TrackerIssue,
  TrackerIssueDetails,
  TrackerIssueRef,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const issue = {
  projectId: "p1",
  tracker: "github",
  externalId: null,
  key: "#12",
  number: 12,
  title: "Something broke",
  state: "closed" as const,
  url: "https://github.com/acme/widgets/issues/12",
  labels: ["bug"],
  author: "octo",
  body: "It broke",
  comments: 2,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  closedAt: "2026-01-02T00:00:00.000Z",
  stateReason: "completed" as const,
  sessionIds: ["s1"],
};

describe("issue tracker contracts", () => {
  it("keeps every capability explicit, all off by default", () => {
    const caps = { ...noTrackerCapabilities(), labels: true, nativePrLinking: true };
    expect(roundTrip(TrackerCapabilities, caps)).toEqual(caps);
    // A flag set missing one capability is rejected rather than defaulted: a caller must
    // never read a flag the adapter didn't state.
    const { phases: _phases, ...missing } = caps;
    expect(TrackerCapabilities.safeParse(missing).success).toBe(false);
    expect(Object.values(noTrackerCapabilities()).every((v) => v === false)).toBe(true);
  });

  it("round-trips an issue reference with or without a numeric key", () => {
    const ref = { key: "#12", number: 12, url: issue.url, title: issue.title };
    expect(roundTrip(TrackerIssueRef, ref)).toEqual(ref);
    expect(roundTrip(TrackerIssueRef, { ...ref, key: "PROJ-12", number: null })).toMatchObject({
      key: "PROJ-12",
      number: null,
    });
    expect(TrackerIssueRef.safeParse({ ...ref, key: "" }).success).toBe(false);
    expect(TrackerIssueRef.safeParse({ ...ref, url: "not a url" }).success).toBe(false);
  });

  it("round-trips an issue and its details", () => {
    expect(roundTrip(TrackerIssue, issue)).toEqual(issue);
    // Older rows may not carry the lifecycle fields yet.
    const minimal = { ...issue, stateReason: null, closedAt: null, sessionIds: [] };
    expect(roundTrip(TrackerIssue, minimal)).toEqual(minimal);
    const details = {
      ...issue,
      recentComments: [
        {
          id: 1,
          author: "octo",
          body: "fixed",
          createdAt: issue.updatedAt,
          url: `${issue.url}#issuecomment-1`,
        },
      ],
    };
    expect(roundTrip(TrackerIssueDetails, details)).toEqual(details);
  });
});
