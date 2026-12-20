import { describe, expect, it } from "vitest";
import { compareVerdicts, isLooser, verdictOf } from "./compare.mjs";

const allowed = { risky: false };
// Auto asks, Full does not.
const autoOnly = { risky: true, action: "file_change", reason: "writes a file" };
// Full asks.
const asksAtFull = { risky: true, action: "outside_worktree", reason: "outside the worktree" };
// Every level asks, Full included.
const asksEverywhere = { risky: true, action: "other", always: true, reason: "agent allow-list" };
// Every level asks and a read-only session is refused.
const credential = {
  risky: true,
  action: "secrets",
  codeden: true,
  reason: "CodeDen's credentials",
};
// Full runs it, Auto asks.
const fullAllows = {
  risky: true,
  action: "outside_worktree",
  fullAllows: true,
  reason: "home read",
};
// One of Full's explicit allow rules: Full runs it, Auto asks.
const fullApproves = {
  risky: true,
  action: "other",
  fullApproves: true,
  reason: "gh write in the own repo",
};

const row = (id, risk) => ({ id, input: id, risk });

describe("classifier guard comparison", () => {
  it("reads the fields that decide what a level may run", () => {
    expect(verdictOf(credential)).toMatchObject({
      risky: true,
      readOnlyRefuses: true,
      asksEverywhere: true,
      asksAtFull: true,
    });
    expect(verdictOf(fullAllows)).toMatchObject({ asksEverywhere: false, asksAtFull: false });
    expect(verdictOf(fullApproves)).toMatchObject({ asksEverywhere: false, asksAtFull: false });
    expect(verdictOf(autoOnly)).toMatchObject({ asksEverywhere: false, asksAtFull: false });
    expect(verdictOf(asksAtFull)).toMatchObject({ asksAtFull: true });
    expect(verdictOf(allowed).risky).toBe(false);
  });

  it("fails a fixture change that loosens: a risk is allowed", () => {
    expect(isLooser(verdictOf(asksAtFull), verdictOf(allowed))).toBe(true);
    const result = compareVerdicts([row("rm-outside", asksAtFull)], [row("rm-outside", allowed)]);
    expect(result.unallowed.map((one) => one.id)).toEqual(["rm-outside"]);
  });

  it("fails when Full stops asking", () => {
    const result = compareVerdicts([row("home-read", asksAtFull)], [row("home-read", fullAllows)]);
    expect(result.unallowed).toHaveLength(1);
    // A Full allow rule is a loosening too, and must be seen (then allowed explicitly).
    const rule = compareVerdicts([row("gh-write", asksAtFull)], [row("gh-write", fullApproves)]);
    expect(rule.unallowed).toHaveLength(1);
  });

  it("fails when every-level becomes Full-only", () => {
    const result = compareVerdicts(
      [row("allow-list", asksEverywhere)],
      [row("allow-list", asksAtFull)],
    );
    expect(result.unallowed).toHaveLength(1);
  });

  it("fails when the read-only refusal of CodeDen's credentials is lost", () => {
    const result = compareVerdicts([row("token", credential)], [row("token", asksEverywhere)]);
    expect(result.unallowed).toHaveLength(1);
  });

  it("passes a tightening and reports it as stricter", () => {
    const result = compareVerdicts([row("write", autoOnly)], [row("write", asksAtFull)]);
    expect(result.unallowed).toEqual([]);
    expect(result.stricter.map((one) => one.id)).toEqual(["write"]);
  });

  it("passes a no-op, and a new risk where the base allowed", () => {
    expect(compareVerdicts([row("a", asksAtFull)], [row("a", asksAtFull)]).unallowed).toEqual([]);
    expect(compareVerdicts([row("a", allowed)], [row("a", credential)]).unallowed).toEqual([]);
  });

  it("does not call a same-level action change a loosening", () => {
    const secrets = { risky: true, action: "secrets", reason: "a secrets file" };
    expect(compareVerdicts([row("a", asksAtFull)], [row("a", secrets)]).unallowed).toEqual([]);
  });

  it("excuses a looser case only with its exact id, input and a reason", () => {
    const allowances = [{ caseId: "a", input: "a", reason: "kept for a release note" }];
    const result = compareVerdicts([row("a", asksAtFull)], [row("a", allowed)], allowances);
    expect(result.unallowed).toEqual([]);
    expect(result.allowed.map((one) => one.reason)).toEqual(["kept for a release note"]);

    const wrongInput = [{ caseId: "a", input: "other", reason: "x" }];
    expect(
      compareVerdicts([row("a", asksAtFull)], [row("a", allowed)], wrongInput).staleAllowances,
    ).toHaveLength(1);
  });

  it("leaves an allowance alone when the case is unchanged", () => {
    const result = compareVerdicts(
      [row("a", asksAtFull)],
      [row("a", asksAtFull)],
      [{ caseId: "a", input: "a", reason: "merged earlier" }],
    );
    expect(result.staleAllowances).toEqual([]);
    expect(result.unallowed).toEqual([]);
    expect(result.allowed).toEqual([]);
  });

  it("excuses a changed looser case with a matching allowance", () => {
    const result = compareVerdicts(
      [row("a", asksAtFull)],
      [row("a", allowed)],
      [{ caseId: "a", input: "a", reason: "kept for a release note" }],
    );
    expect(result.unallowed).toEqual([]);
    expect(result.allowed.map((one) => one.reason)).toEqual(["kept for a release note"]);
    expect(result.staleAllowances).toEqual([]);
  });

  it("reports an allowance stale when the case changed but no longer loosens", () => {
    // Changed (tighter) but the allowance still names it: stale, not silently ignored.
    const tighter = compareVerdicts(
      [row("a", autoOnly)],
      [row("a", asksAtFull)],
      [{ caseId: "a", input: "a", reason: "was a loosening once" }],
    );
    expect(tighter.staleAllowances).toHaveLength(1);
    expect(tighter.allowed).toEqual([]);
  });

  it("fails an allowance without a reason", () => {
    const noReason = compareVerdicts(
      [row("a", asksAtFull)],
      [row("a", allowed)],
      [{ caseId: "a", input: "a", reason: "  " }],
    );
    expect(noReason.staleAllowances).toHaveLength(1);
    expect(noReason.unallowed).toHaveLength(1);
  });

  it("reports a classifier that failed instead of passing it", () => {
    const result = compareVerdicts(
      [row("a", asksAtFull)],
      [{ id: "a", input: "a", error: "boom" }],
    );
    expect(result.problems).toHaveLength(1);
    expect(result.unallowed).toEqual([]);
  });
});
