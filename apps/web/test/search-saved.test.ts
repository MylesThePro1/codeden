import type { SavedTranscriptSearch } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  findSavedSearch,
  findSavedSearchByName,
  normalizeSavedName,
  normalizeSavedQuery,
  sameTranscriptSearch,
  savedSearchSummary,
  type TranscriptSearchToSave,
} from "@/lib/search";

const saved: SavedTranscriptSearch = {
  id: "saved_1",
  name: "Webhook retries",
  q: "webhook retry",
  projectId: "p1",
  role: "pm",
  includeArchived: false,
  createdAt: "2026-12-15T10:00:00.000Z",
};

describe("saved transcript searches", () => {
  it("normalizes a query the way it is searched and stored", () => {
    expect(normalizeSavedQuery("  cart   hook\t")).toBe("cart hook");
    expect(normalizeSavedQuery("cart\u0000hook")).toBe("cart hook");
  });

  it("matches the same query and filters, and nothing else", () => {
    const same = {
      q: " webhook  retry ",
      projectId: "p1",
      role: "pm" as const,
      includeArchived: false,
    };
    expect(sameTranscriptSearch(saved, same)).toBe(true);
    expect(sameTranscriptSearch(saved, { ...same, q: "webhook" })).toBe(false);
    expect(sameTranscriptSearch(saved, { ...same, projectId: "p2" })).toBe(false);
    expect(sameTranscriptSearch(saved, { ...same, role: "agent" })).toBe(false);
    expect(sameTranscriptSearch(saved, { ...same, includeArchived: true })).toBe(false);
  });

  it("treats omitted archived as included, as a search does", () => {
    const open = { ...saved, includeArchived: true };
    expect(sameTranscriptSearch(open, { q: saved.q, projectId: "p1", role: "pm" })).toBe(true);
    expect(
      sameTranscriptSearch(open, {
        q: saved.q,
        projectId: "p1",
        role: "pm",
        includeArchived: false,
      }),
    ).toBe(false);
  });

  it("compares kind, tool-kind and date filters as the same search (#107)", () => {
    const filtered: SavedTranscriptSearch = {
      ...saved,
      kinds: ["tool_call"],
      toolKinds: ["command"],
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    };
    const base: TranscriptSearchToSave = {
      q: saved.q,
      projectId: "p1",
      role: "pm",
      includeArchived: false,
      kinds: ["tool_call"],
      toolKinds: ["command"],
      from: "2026-01-01T01:00:00.000+01:00",
      to: "2026-02-01T00:00:00.000Z",
    };
    // The same instant written with an offset is the same filter.
    expect(sameTranscriptSearch(filtered, base)).toBe(true);
    expect(sameTranscriptSearch(filtered, { ...base, kinds: ["user_message"] })).toBe(false);
    expect(sameTranscriptSearch(filtered, { ...base, toolKinds: ["file_read"] })).toBe(false);
    expect(sameTranscriptSearch(filtered, { ...base, kinds: undefined })).toBe(false);
    expect(sameTranscriptSearch(filtered, { ...base, from: "2026-01-02T00:00:00.000Z" })).toBe(
      false,
    );
    expect(sameTranscriptSearch(filtered, { ...base, to: undefined })).toBe(false);
    // Kind order does not make a different search.
    const two: SavedTranscriptSearch = { ...filtered, kinds: ["tool_call", "plan"] };
    expect(sameTranscriptSearch(two, { ...base, kinds: ["plan", "tool_call"] })).toBe(true);
    expect(findSavedSearch([filtered], base)?.id).toBe("saved_1");
  });

  it("finds a saved search by name, ignoring case and surrounding whitespace (#107)", () => {
    expect(normalizeSavedName("  WebHook Retries ")).toBe("webhook retries");
    expect(findSavedSearchByName([saved], "webhook retries")?.id).toBe("saved_1");
    expect(findSavedSearchByName([saved], " WEBHOOK RETRIES ")?.id).toBe("saved_1");
    expect(findSavedSearchByName([saved], "cart")).toBeUndefined();
    // The entry itself is skipped, so re-saving under its own name is not a clash.
    expect(findSavedSearchByName([saved], "Webhook retries", "saved_1")).toBeUndefined();
  });

  it("finds a saved search by what is on screen", () => {
    expect(
      findSavedSearch([saved], {
        q: "webhook retry",
        projectId: "p1",
        role: "pm",
        includeArchived: false,
      })?.id,
    ).toBe("saved_1");
    expect(findSavedSearch([saved], { q: "cart" })).toBeUndefined();
    expect(findSavedSearch([], { q: "webhook retry" })).toBeUndefined();
  });

  it("summarizes filters in a phrase, naming the project when known", () => {
    expect(savedSearchSummary(saved, "Work")).toBe("Work · PMs · no archived");
    expect(savedSearchSummary(saved)).toBe("One project · PMs · no archived");
    expect(savedSearchSummary({ includeArchived: true })).toBe("");
    expect(savedSearchSummary({ role: "agent", includeArchived: true })).toBe("Agents");
    expect(
      savedSearchSummary({
        kinds: ["tool_call"],
        toolKinds: ["command", "file_edit"],
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-02-01T00:00:00.000Z",
        includeArchived: true,
      }),
    ).toBe("Tool calls · Command, Edit · 2026-01-01 – 2026-02-01");
    expect(savedSearchSummary({ from: "2026-01-01T00:00:00.000Z", includeArchived: true })).toBe(
      "from 2026-01-01",
    );
  });
});
