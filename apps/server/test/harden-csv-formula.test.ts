import type { UsageQuery } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { hardenCsvCell } from "../src/harden/csv-formula";
import type { PricedRow } from "../src/services/usage/aggregate";
import { type ReportNames, toCsv } from "../src/services/usage/report";
import { atOnce } from "../src/services/usage/slices";

describe("hardenCsvCell", () => {
  it("prefixes text that starts like a formula with a single quote", () => {
    for (const s of ["=SUM(A1)", "+1+2", "-1+2", "@cmd", "\tx", "\rx", "-", "=", "-x"]) {
      expect(hardenCsvCell(s)).toBe(`'${s}`);
    }
  });

  it("leaves other text, numbers, plain numeric text and nulls as they are", () => {
    for (const s of ["Shop", "", " =x", "a=b", "'=x", "0.500000", "-0.500000", "-12", "12"]) {
      expect(hardenCsvCell(s)).toBe(s);
    }
    expect(hardenCsvCell(-5)).toBe(-5);
    expect(hardenCsvCell(0)).toBe(0);
    expect(hardenCsvCell(null)).toBeNull();
  });

  it("does not exempt text that only starts like a number", () => {
    expect(hardenCsvCell("-1-2")).toBe("'-1-2");
    expect(hardenCsvCell("-1e5")).toBe("'-1e5");
    expect(hardenCsvCell("-1.")).toBe("'-1.");
  });
});

describe("the usage report's CSV export", () => {
  const week: UsageQuery = { from: "2026-12-08", to: "2026-12-14" };
  const row = (over: Partial<PricedRow>): PricedRow => ({
    sessionId: "s1",
    turnId: "t1",
    projectId: "p1",
    provider: "claude",
    model: "claude-opus-5-5",
    role: "agent",
    source: "user",
    automationId: null,
    kind: "work",
    inputTokens: 100,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    reportedCostUsd: null,
    costUsd: 1,
    costSource: "estimated",
    notionalUsd: 0,
    unpriced: false,
    unreported: false,
    tokensEstimated: false,
    ts: "2026-12-10T12:00:00.000Z",
    day: "2026-12-10",
    ...over,
  });
  const names = (project: string): ReportNames => ({
    project: () => project,
    automation: () => null,
    session: () => null,
    merged: () => false,
  });
  const exportCsv = (rows: PricedRow[], reportNames: ReportNames) =>
    atOnce(toCsv(rows, week, reportNames)).join("");
  const line = (csv: string) => csv.split("\r\n")[1] ?? "";

  it("writes a formula-like project name as text", () => {
    expect(line(exportCsv([row({})], names("=HYPERLINK(1)")))).toContain(",'=HYPERLINK(1),");
    expect(line(exportCsv([row({})], names("@SUM(1)")))).toContain(",'@SUM(1),");
  });

  it("keeps the quoting: a neutralised cell with a comma, quote or line break is still quoted", () => {
    const out = line(exportCsv([row({})], names('=1,"2"')));
    expect(out).toContain(`,"'=1,""2""",`);
    const cr = exportCsv([row({})], names("\r=1"));
    expect(cr).toContain(`,"'\r=1",`);
  });

  it("leaves negative costs and token counts as numbers", () => {
    const out = line(exportCsv([row({ costUsd: -0.5, inputTokens: -3 })], names("Shop")));
    expect(out).toContain(",Shop,");
    expect(out).toContain(",-3,10,");
    expect(out).toContain(",-0.500000,estimated");
  });
});
