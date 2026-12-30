import { describe, expect, it } from "vitest";
import {
  defaultSettings,
  EventEnvelope,
  ListMemoryQuery,
  MemoryEntry,
  Settings,
  UpdateMemoryEntryRequest,
} from "../src";

function roundTrip<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  const first = schema.parse(value);
  const second = schema.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return second;
}

const entry = {
  id: "memory-1",
  projectId: "p-app",
  kind: "decision",
  text: "Builds run with pnpm, never npm (npm rewrites the lockfile).",
  state: "staged",
  sourceSessionId: "s-1",
  sourceTurnIds: ["u1", "u2"],
  providerId: "claude",
  modelId: "opus",
  dataPolicy: {
    training: "no-train",
    retention: "unknown",
    source: "https://www.anthropic.com/legal/commercial-terms",
    checkedAt: "2026-12-13",
  },
  inputChars: 12_345,
  outputChars: 210,
  createdAt: "2026-12-14T10:00:00.000Z",
  updatedAt: "2026-12-14T10:00:00.000Z",
  decidedAt: null,
  skillPath: null,
};

// #84: staged/durable project memory flushed before compaction.
describe("memory entries (#84)", () => {
  it("round-trips a staged entry with its producing model and data policy", () => {
    expect(roundTrip(MemoryEntry, entry)).toEqual(entry);
    expect(
      roundTrip(MemoryEntry, { ...entry, kind: "open_thread", state: "durable" }),
    ).toMatchObject({ kind: "open_thread", state: "durable" });
  });

  it("rejects unknown kinds and states", () => {
    expect(MemoryEntry.safeParse({ ...entry, kind: "diary" }).success).toBe(false);
    expect(MemoryEntry.safeParse({ ...entry, state: "approved" }).success).toBe(false);
    expect(MemoryEntry.safeParse({ ...entry, text: "" }).success).toBe(false);
  });

  it("accepts skill_suggestion (decision 284) and defaults skillPath to null", () => {
    const suggestion = roundTrip(MemoryEntry, { ...entry, kind: "skill_suggestion" });
    expect(suggestion.skillPath).toBeNull();
    expect(MemoryEntry.parse({ ...entry }).skillPath).toBeNull();
    expect(
      roundTrip(MemoryEntry, {
        ...entry,
        kind: "skill_suggestion",
        state: "durable",
        decidedAt: entry.createdAt,
        skillPath: "E:\\proj\\.codeden\\skills\\release-check\\SKILL.md",
      }).skillPath,
    ).toContain("release-check");
  });

  it("round-trips the memory.entry event and the list query", () => {
    const event = roundTrip(EventEnvelope, {
      seq: 7,
      sessionId: "s-1",
      type: "memory.entry",
      ts: "2026-12-14T10:00:00.000Z",
      payload: { entry },
    });
    expect(event.type).toBe("memory.entry");
    expect(roundTrip(ListMemoryQuery, { projectId: "p-app", state: "staged" })).toEqual({
      projectId: "p-app",
      state: "staged",
    });
    expect(ListMemoryQuery.parse({})).toEqual({});
  });

  it("edits a staged entry's text, and only that", () => {
    expect(roundTrip(UpdateMemoryEntryRequest, { text: "edited" })).toEqual({ text: "edited" });
    expect(UpdateMemoryEntryRequest.safeParse({}).success).toBe(false);
    expect(UpdateMemoryEntryRequest.safeParse({ state: "durable" }).success).toBe(false);
  });

  it("defaults the flush off with hard caps, so older settings files parse unchanged", () => {
    expect(defaultSettings().memoryFlush).toEqual({
      enabled: false,
      autoApprove: false,
      minRemainingLimitPercent: 10,
      maxTranscriptChars: 24_000,
      maxEntriesPerFlush: 8,
      maxEntryChars: 500,
    });
    // A settings file written before memoryFlush existed parses to the same defaults.
    const { memoryFlush: _before, ...rest } = defaultSettings();
    void _before;
    expect(Settings.parse(rest).memoryFlush.enabled).toBe(false);
  });

  it("bounds the caps", () => {
    // Beyond the hardest cap the settings are refused outright, never silently widened.
    expect(Settings.safeParse({ memoryFlush: { maxTranscriptChars: 1_000_000 } }).success).toBe(
      false,
    );
    expect(Settings.safeParse({ memoryFlush: { maxEntriesPerFlush: 0 } }).success).toBe(false);
    expect(Settings.safeParse({ memoryFlush: { minRemainingLimitPercent: 101 } }).success).toBe(
      false,
    );
    expect(Settings.safeParse({ memoryFlush: { autoApprove: "yes" } }).success).toBe(false);
  });
});
