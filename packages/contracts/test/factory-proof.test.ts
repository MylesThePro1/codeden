import { describe, expect, it } from "vitest";
import {
  FactoryProofEntry,
  FactoryProofResponse,
  type MergeCheck,
  proofCheckGroups,
  proofDelivery,
  proofScreenshotsFor,
} from "../src";
import { sampleProject, ts } from "./fixtures";

const check = (
  name: MergeCheck["name"],
  state: MergeCheck["state"],
  detail: string | null = null,
) => ({
  name,
  state,
  detail,
  escalate: false,
  at: ts,
});

describe("proof delivery (merged vs live, #30)", () => {
  it("reads a watched green merge as live, and a still-watched merge as not live", () => {
    // Watching success ends with no note (`progress.ts`); every unverified ending keeps one.
    expect(proofDelivery({ stage: "merged", mergedAt: ts, note: null })).toBe("live");
    expect(proofDelivery({ stage: "merged", mergedAt: ts, note: "" })).toBe("live");
    // Merged automatically, CI on the default branch not yet judged: merged, not live.
    expect(
      proofDelivery({ stage: "watching", mergedAt: ts, note: "Merged; watching CI on main" }),
    ).toBe("merged_waiting_main_ci");
  });

  it("never calls a merged item with an unverified note live", () => {
    for (const note of [
      "Merged on GitHub",
      "No CI ran on the default branch",
      "Main CI did not finish within 120 minutes",
      "Could not read CI on main for abc1234: offline",
      "Merged (no merge commit reported)",
      "The loop was resumed before CI on the default branch reported on this revert",
      "CI on main failed, but #9 merged before it, broke it and is being reverted, so this one is not",
    ]) {
      expect(proofDelivery({ stage: "merged", mergedAt: ts, note }), note).toBe(
        "merged_live_unchecked",
      );
    }
  });

  it("keeps main-red, reverted and never-merged apart", () => {
    expect(
      proofDelivery({
        stage: "merged",
        mergedAt: ts,
        note: "CI still fails after the revert (ci)",
      }),
    ).toBe("merged_main_red");
    expect(proofDelivery({ stage: "reverted", mergedAt: ts, note: "revert PR #7 is open" })).toBe(
      "reverted",
    );
    for (const stage of ["failed", "rejected", "escalated", "verifying", "building"]) {
      expect(proofDelivery({ stage, mergedAt: null, note: null }), stage).toBe("not_merged");
    }
    // A merged stage without a merge time has no merge to prove live.
    expect(proofDelivery({ stage: "merged", mergedAt: null, note: null })).toBe("not_merged");
  });
});

describe("proof check groups (never blank-as-passed, #30)", () => {
  it("lists skipped and pending checks as not checked, with their reasons", () => {
    const groups = proofCheckGroups({
      checks: [
        check("ci", "pass"),
        check("tests", "pass", "2 test files changed"),
        check(
          "review",
          "skipped",
          "Reviews are off: no agent review, CI and the other checks decide",
        ),
        check("ui_evidence", "skipped", "No UI files changed"),
        check("security", "pending", "Waiting for the reviewer's security pass"),
        check("size", "fail", "9,000 lines, over the limit"),
      ],
    });
    expect(groups.passed.map((c) => c.name)).toEqual(["ci", "tests"]);
    expect(groups.failed.map((c) => c.name)).toEqual(["size"]);
    expect(groups.notChecked).toContainEqual({
      name: "review",
      state: "skipped",
      detail: "Reviews are off: no agent review, CI and the other checks decide",
    });
    expect(groups.notChecked).toContainEqual({
      name: "ui_evidence",
      state: "skipped",
      detail: "No UI files changed",
    });
    expect(groups.notChecked).toContainEqual({
      name: "security",
      state: "pending",
      detail: "Waiting for the reviewer's security pass",
    });
    // Checks with no recorded result are missing, not passed.
    expect(groups.notChecked).toContainEqual({
      name: "test_results",
      state: "missing",
      detail: null,
    });
    expect(groups.notChecked).toContainEqual({
      name: "owner_comment",
      state: "missing",
      detail: null,
    });
    expect(groups.notChecked).toContainEqual({
      name: "protected_paths",
      state: "missing",
      detail: null,
    });
    expect(groups.notChecked.map((c) => c.name)).not.toContain("ci");
  });

  it("reads an item with no checks at all as checked nothing", () => {
    const groups = proofCheckGroups({ checks: [] });
    expect(groups.passed).toEqual([]);
    expect(groups.failed).toEqual([]);
    expect(groups.notChecked).toHaveLength(9);
    expect(groups.notChecked.every((c) => c.state === "missing")).toBe(true);
  });
});

describe("proof screenshots and entry round-trip (#30)", () => {
  it("matches screenshots by the item's sessions first, then its issue, each once", () => {
    const shots = [
      { artifactId: "a1", sessionId: "s-builder", issueNumber: 42 },
      { artifactId: "a2", sessionId: "s-other", issueNumber: 42 },
      { artifactId: "a3", sessionId: "s-builder", issueNumber: 7 },
      { artifactId: "a4", sessionId: "s-other", issueNumber: 7 },
    ];
    const mine = proofScreenshotsFor(
      { sessionIds: ["s-builder"], issue: { number: 42 } },
      shots,
    ).map((s) => s.artifactId);
    expect(mine).toEqual(["a1", "a3", "a2"]);
    expect(proofScreenshotsFor({ sessionIds: [], issue: null }, shots)).toEqual([]);
  });

  it("round-trips a proof entry and response", () => {
    const entry = {
      projectId: sampleProject.id,
      projectName: sampleProject.name,
      itemId: "item-1",
      title: "Fix the checkout total",
      stage: "watching" as const,
      delivery: "merged_waiting_main_ci" as const,
      note: "Merged; watching CI on the default branch",
      reason: null,
      issue: { number: 42, url: "https://github.com/acme/app/issues/42" },
      pr: { number: 43, url: "https://github.com/acme/app/pull/43", state: "merged" as const },
      checks: [check("ci", "pass"), check("review", "skipped", "Reviews are off")],
      verdict: null,
      sessionIds: ["s-builder"],
      mergedAt: ts,
      finishedAt: null,
      updatedAt: ts,
    };
    expect(FactoryProofEntry.parse(entry)).toEqual(entry);
    expect(FactoryProofResponse.parse({ entries: [entry] })).toEqual({ entries: [entry] });
    expect(FactoryProofEntry.safeParse({ ...entry, delivery: "green" }).success).toBe(false);
  });
});
