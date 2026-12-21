import { describe, expect, it } from "vitest";
import {
  EventEnvelope,
  TechDebtAction,
  TechDebtFinding,
  TechDebtImportRequest,
  TechDebtView,
} from "../src";

const ts = "2026-11-07T10:00:00.000Z";

const finding: TechDebtFinding = {
  projectId: "p1",
  source: "github_issue",
  sourceRef: "acme/widgets#645",
  externalId: "a".repeat(64),
  location: "apps/web/src/foo.tsx:12",
  text: "The button has no focus ring",
  receipt: "pnpm --filter @codeden/web test",
  pr: "#91",
  date: ts,
  status: "open",
  reason: null,
  importedAt: ts,
  updatedAt: ts,
};

const view: TechDebtView = {
  projectId: "p1",
  repo: "acme/widgets",
  sync: { lastSyncAt: ts, lastError: null },
  counts: {
    openIssues: 0,
    staleIssues: 0,
    openPrs: 0,
    stalePrs: 0,
    failingPrs: 0,
    findingsOpen: 1,
    findingsFixed: 0,
    findingsDismissed: 0,
  },
  labelCounts: [],
  issues: [],
  prs: [],
  findings: [finding],
  generatedAt: ts,
};

describe("tech debt contracts", () => {
  it("round-trips a finding and its event", () => {
    expect(TechDebtFinding.parse(JSON.parse(JSON.stringify(finding)))).toEqual(finding);
    const event = {
      seq: 7,
      sessionId: null,
      ts,
      type: "tech_debt.finding_updated",
      payload: { finding },
    };
    expect(EventEnvelope.parse(event)).toEqual(event);
  });

  it("round-trips a view and an import request", () => {
    expect(TechDebtView.parse(JSON.parse(JSON.stringify(view)))).toEqual(view);
    expect(TechDebtImportRequest.parse({ issue: "acme/widgets#645" })).toEqual({
      issue: "acme/widgets#645",
    });
  });

  it("round-trips each action and keeps the dismiss reason required", () => {
    const ref = { source: finding.source, sourceRef: finding.sourceRef, externalId: finding.externalId };
    for (const action of [
      { action: "fixed" as const, finding: ref },
      { action: "dismiss" as const, finding: ref, reason: "duplicate" },
      { action: "reopen" as const, finding: ref },
    ]) {
      expect(TechDebtAction.parse(action)).toEqual(action);
    }
    expect(TechDebtAction.safeParse({ action: "dismiss", finding: ref }).success).toBe(false);
  });
});
