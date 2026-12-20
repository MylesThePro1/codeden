import { describe, expect, it } from "vitest";
import { Session, UpdateSessionRequest } from "../src";
import { sampleSession } from "./fixtures";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

describe("session pin and snooze contracts (#266)", () => {
  it("pins and snoozes through PATCH /api/sessions/:id", () => {
    expect(roundTrip(UpdateSessionRequest, { pinned: true })).toEqual({ pinned: true });
    const until = "2026-12-20T09:00:00.000Z";
    expect(roundTrip(UpdateSessionRequest, { snoozedUntil: until })).toEqual({
      snoozedUntil: until,
    });
    expect(roundTrip(UpdateSessionRequest, { snoozedUntil: null })).toEqual({ snoozedUntil: null });
    expect(UpdateSessionRequest.safeParse({ snoozedUntil: "tomorrow" }).success).toBe(false);
    expect(() => UpdateSessionRequest.parse({})).toThrow();
  });

  it("carries both on the session, and old sessions still parse", () => {
    const parsed = roundTrip(Session, {
      ...sampleSession,
      pinned: true,
      snoozedUntil: "2026-12-20T09:00:00.000Z",
    });
    expect(parsed.pinned).toBe(true);
    expect(parsed.snoozedUntil).toBe("2026-12-20T09:00:00.000Z");
    expect(Session.parse(sampleSession).pinned).toBeUndefined();
    expect(Session.parse(sampleSession).snoozedUntil).toBeUndefined();
  });
});
