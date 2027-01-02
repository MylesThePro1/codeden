import { describe, expect, it } from "vitest";
import {
  DONE_GATE_MAX_ROUNDS,
  DONE_GATE_NOTICE,
  DoneGateData,
  doneGateCardMessage,
  doneGateEligible,
  doneGateItemId,
  doneGateMessage,
  type Session,
} from "../src";
import { sampleSession } from "./fixtures";

const session = (patch: Partial<Session> = {}): Session => ({ ...sampleSession, ...patch });

describe("doneGateEligible", () => {
  it("gates an agent session with a linked issue by default, including with no config", () => {
    expect(doneGateEligible(session(), undefined)).toBe(true);
    expect(doneGateEligible(session(), null)).toBe(true);
    expect(doneGateEligible(session(), {})).toBe(true);
    expect(doneGateEligible(session(), { doneGate: true })).toBe(true);
    // PM-started agent work is the gate's main target.
    expect(doneGateEligible(session({ startedBy: { kind: "pm", id: "s0" } }), {})).toBe(true);
  });

  it("never gates when the project set doneGate: false", () => {
    expect(doneGateEligible(session(), { doneGate: false })).toBe(false);
  });

  it("never gates a session without a linked issue", () => {
    expect(doneGateEligible(session({ issue: null }), { doneGate: true })).toBe(false);
  });

  it("never gates PM, orchestrator or read-only sessions", () => {
    expect(doneGateEligible(session({ role: "pm" }), { doneGate: true })).toBe(false);
    expect(doneGateEligible(session({ role: "orchestrator" }), { doneGate: true })).toBe(false);
    expect(doneGateEligible(session({ autonomy: "read_only" }), { doneGate: true })).toBe(false);
  });

  it("never gates factory-started sessions", () => {
    expect(
      doneGateEligible(session({ startedBy: { kind: "pm", id: "factory" } }), {
        doneGate: true,
      }),
    ).toBe(false);
  });
});

describe("done gate verdict cards (#578)", () => {
  const failed = DoneGateData.parse({
    outcome: "failed",
    headSha: "abc1234def5678",
    round: 1,
    maxRounds: DONE_GATE_MAX_ROUNDS,
    missing: ["no test evidence"],
  });

  it("round-trips the card data and defaults missing evidence to an empty list", () => {
    expect(DoneGateData.parse({ ...failed, outcome: "passed", missing: undefined })).toMatchObject({
      outcome: "passed",
      missing: [],
    });
    expect(DONE_GATE_NOTICE).toBe("done_gate");
  });

  it("names the verdict on the card: gate: failed or gate: passed", () => {
    expect(doneGateCardMessage(failed)).toBe(
      "gate: failed at abc1234 (round 1 of 3): no test evidence",
    );
    expect(doneGateCardMessage({ ...failed, outcome: "cap_reached", round: 3 })).toContain(
      "escalated to the inbox",
    );
    expect(doneGateCardMessage({ ...failed, outcome: "passed", round: 0, missing: [] })).toBe(
      "gate: passed at abc1234",
    );
  });

  it("tells the session exactly what is missing", () => {
    expect(doneGateMessage(failed)).toContain("- no test evidence");
    expect(doneGateMessage(failed)).toContain("call finish again");
  });

  it("gives each verdict its own item id, one per head, outcome and round", () => {
    expect(doneGateItemId(failed)).toBe("done-gate-abc1234def56-failed-1");
    expect(doneGateItemId({ ...failed, outcome: "passed" })).toBe(
      "done-gate-abc1234def56-passed-1",
    );
    expect(doneGateItemId({ ...failed, headSha: null })).toBe("done-gate-none-failed-1");
  });
});
