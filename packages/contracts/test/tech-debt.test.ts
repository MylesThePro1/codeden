import { describe, expect, it } from "vitest";
import {
  EventEnvelope,
  ImportTechDebtRequest,
  ImportTechDebtResponse,
  TECH_DEBT_EVENT_PAYLOADS,
  TechDebtFinding,
  TechDebtSignals,
  TechDebtView,
  UpdateTechDebtFindingRequest,
} from "../src";

const ts = "2026-12-19T10:00:00.000Z";

const finding: TechDebtFinding = {
  projectId: "p1",
  source: "github",
  externalId: "checklist-0123456789abcdef",
  severity: "low",
  title: "the retry loop never backs off",
  detail: "LOW: apps/server/src/retry.ts:42 the retry loop never backs off",
  path: "apps/server/src/retry.ts",
  line: 42,
  issueNumber: 201,
  url: "https://github.com/acme/widgets/issues/201",
  state: "open",
  createdAt: ts,
  updatedAt: ts,
};

const signals: TechDebtSignals = {
  issues: {
    open: 3,
    unlabeled: 1,
    byLabel: [{ label: "bug", count: 2 }],
    aging: [
      { bucket: "week", count: 1 },
      { bucket: "month", count: 1 },
      { bucket: "quarter", count: 0 },
      { bucket: "older", count: 1 },
    ],
    oldestUpdatedAt: ts,
  },
  prs: {
    open: 2,
    stale: 1,
    failingChecks: 1,
    oldestUpdatedAt: ts,
    attention: [
      {
        number: 4,
        title: "Fix bug",
        url: "https://github.com/acme/widgets/pull/4",
        updatedAt: ts,
        checks: "failure",
        stale: true,
        failingChecks: true,
      },
    ],
  },
  staleAfterDays: 7,
};

describe("tech debt contracts", () => {
  it("round-trips a finding and the view", () => {
    expect(TechDebtFinding.parse(finding)).toEqual(finding);
    const view: TechDebtView = {
      projectId: "p1",
      repo: "acme/widgets",
      signals,
      findings: [finding],
      counts: { open: 1, fixed: 0, dismissed: 0 },
    };
    expect(TechDebtView.parse(view)).toEqual(view);
    expect(TechDebtSignals.parse(signals)).toEqual(signals);
  });

  it("round-trips the import and update requests", () => {
    expect(ImportTechDebtRequest.parse({ issueNumber: 201 })).toEqual({ issueNumber: 201 });
    expect(ImportTechDebtRequest.safeParse({ issueNumber: 0 }).success).toBe(false);
    const update = UpdateTechDebtFindingRequest.parse({
      source: "github",
      externalId: finding.externalId,
      state: "dismissed",
    });
    expect(update.state).toBe("dismissed");
    expect(
      ImportTechDebtResponse.parse({
        issueNumber: 201,
        created: 1,
        existing: 0,
        ignored: 2,
        findings: [finding],
      }).findings,
    ).toHaveLength(1);
  });

  it("parses the ledger events", () => {
    const imported = EventEnvelope.parse({
      seq: 1,
      sessionId: null,
      ts,
      type: "tech_debt.imported",
      payload: { projectId: "p1", issueNumber: 201, findings: [finding] },
    });
    expect(imported.type).toBe("tech_debt.imported");
    expect(
      TECH_DEBT_EVENT_PAYLOADS["tech_debt.finding_updated"].parse({ finding }).finding,
    ).toEqual(finding);
  });
});
