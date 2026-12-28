import { describe, expect, it } from "vitest";
import { doneGateEligible, type Session } from "../src";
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
