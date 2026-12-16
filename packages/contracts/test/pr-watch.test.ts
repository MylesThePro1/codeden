import { describe, expect, it } from "vitest";
import { Session, StartSessionRequest, UpdateSessionRequest } from "../src";
import { sampleSession } from "./fixtures";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

describe("per-session PR watch contracts (#93)", () => {
  it("starts a session with the watch on, absent meaning off", () => {
    expect(roundTrip(StartSessionRequest, { projectId: "p1", prWatch: true }).prWatch).toBe(true);
    expect(StartSessionRequest.parse({ projectId: "p1" }).prWatch).toBeUndefined();
    expect(() => StartSessionRequest.parse({ projectId: "p1", prWatch: "yes" })).toThrow();
  });

  it("turns the watch on and off with PATCH /api/sessions/:id", () => {
    expect(roundTrip(UpdateSessionRequest, { prWatch: true })).toEqual({ prWatch: true });
    expect(roundTrip(UpdateSessionRequest, { prWatch: false })).toEqual({ prWatch: false });
    expect(() => UpdateSessionRequest.parse({})).toThrow();
  });

  it("carries the watch on the session, absent meaning off", () => {
    expect(roundTrip(Session, { ...sampleSession, prWatch: true }).prWatch).toBe(true);
    expect(roundTrip(Session, sampleSession).prWatch).toBeUndefined();
  });
});
