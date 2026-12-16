import type { SavedTranscriptSearch } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  findSavedSearch,
  normalizeSavedQuery,
  sameTranscriptSearch,
  savedSearchSummary,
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
  });
});
