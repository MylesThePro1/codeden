import { describe, expect, it } from "vitest";
import {
  cleanSearchQuery,
  foldSearchText,
  SAVED_TRANSCRIPT_SEARCH_MAX,
  SavedTranscriptSearch,
  SavedTranscriptSearches,
  searchMatchRanges,
  searchTerms,
  TranscriptSearchQuery,
  TranscriptSearchResponse,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: T) =>
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

describe("transcript search contracts", () => {
  it("round-trips a response with a tool call hit, a subagent anchor and a next page", () => {
    roundTrip(TranscriptSearchResponse, {
      query: "prisma migrate",
      hits: [
        {
          sessionId: "s1",
          threadId: "t-child",
          itemId: "i9",
          anchorItemId: "i3",
          kind: "tool_call",
          toolKind: "command",
          snippet: [
            { text: "$ npx ", match: false },
            { text: "prisma migrate", match: true },
            { text: " dev", match: false },
          ],
          ts: "2026-11-12T10:00:00.000Z",
        },
      ],
      nextCursor: "1762941600000000",
    });
    roundTrip(TranscriptSearchResponse, { query: "cart", hits: [], nextCursor: null });
  });

  it("parses query strings: trims, defaults and caps the limit", () => {
    expect(TranscriptSearchQuery.parse({ q: "  webhook retry " })).toEqual({
      q: "webhook retry",
      includeArchived: true,
      limit: 20,
    });
    expect(TranscriptSearchQuery.parse({ q: "cart", limit: "5", projectId: "p1" })).toEqual({
      q: "cart",
      includeArchived: true,
      limit: 5,
      projectId: "p1",
    });
    // The in-session prompt jump (#91) scopes the search to one session.
    expect(TranscriptSearchQuery.parse({ q: "cart", sessionId: "s1" })).toMatchObject({
      sessionId: "s1",
    });
    expect(TranscriptSearchQuery.safeParse({ q: "cart", limit: "101" }).success).toBe(false);
    expect(TranscriptSearchQuery.safeParse({ q: "   " }).success).toBe(false);
    expect(TranscriptSearchQuery.safeParse({ q: "x".repeat(201) }).success).toBe(false);
  });

  it("parses the role and archived filters and the cursor from a query string", () => {
    expect(
      TranscriptSearchQuery.parse({
        q: "deploy",
        role: "pm",
        includeArchived: "false",
        cursor: "1762941600000000",
      }),
    ).toEqual({
      q: "deploy",
      role: "pm",
      includeArchived: false,
      cursor: "1762941600000000",
      limit: 20,
    });
    expect(TranscriptSearchQuery.parse({ q: "deploy", includeArchived: "true" })).toMatchObject({
      includeArchived: true,
    });
    expect(TranscriptSearchQuery.parse({ q: "deploy", includeArchived: false })).toMatchObject({
      includeArchived: false,
    });
    for (const bad of [
      { role: "boss" },
      { includeArchived: "yes" },
      { cursor: "abc" },
      { cursor: "-1" },
      { cursor: "1".repeat(17) },
    ]) {
      const parsed = TranscriptSearchQuery.safeParse({ q: "deploy", ...bad });
      expect(parsed.success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("parses kind, tool-kind and date-range filters from a query string (#107)", () => {
    expect(
      TranscriptSearchQuery.parse({
        q: "gradlew",
        kinds: "tool_call, user_message,tool_call",
        toolKinds: "command",
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-02-01T00:00:00.000Z",
      }),
    ).toEqual({
      q: "gradlew",
      kinds: ["tool_call", "user_message"],
      toolKinds: ["command"],
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
      includeArchived: true,
      limit: 20,
    });
    // Arrays from code are accepted as they are.
    expect(
      TranscriptSearchQuery.parse({ q: "gradlew", kinds: ["plan"], toolKinds: ["web", "search"] }),
    ).toMatchObject({ kinds: ["plan"], toolKinds: ["web", "search"] });
    for (const bad of [
      { kinds: "bogus" },
      { kinds: "tool_call,bogus" },
      { kinds: "" },
      { toolKinds: "bogus" },
      { from: "2026-01-01" },
      { to: "yesterday" },
      { from: "2026-02-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" },
    ]) {
      const parsed = TranscriptSearchQuery.safeParse({ q: "gradlew", ...bad });
      expect(parsed.success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("saved transcript searches", () => {
  const saved = {
    id: "saved_1",
    name: "Webhook retries",
    q: "webhook retry",
    projectId: "p1",
    role: "agent" as const,
    includeArchived: false,
    createdAt: "2026-12-15T10:00:00.000Z",
  };

  it("round-trips a saved search with its filters", () => {
    roundTrip(SavedTranscriptSearch, saved);
    roundTrip(SavedTranscriptSearches, [saved]);
    // Archived sessions are included by default, as in a search query.
    expect(SavedTranscriptSearch.parse({ ...saved, includeArchived: undefined })).toMatchObject({
      includeArchived: true,
    });
    // Names and queries are trimmed.
    expect(
      SavedTranscriptSearch.parse({ ...saved, name: " Webhook retries ", q: " cart " }),
    ).toMatchObject({
      name: "Webhook retries",
      q: "cart",
    });
  });

  it("rejects empty or over-long names and queries, bad filters, duplicate ids and too many", () => {
    for (const bad of [
      { ...saved, name: "   " },
      { ...saved, name: "x".repeat(81) },
      { ...saved, q: "   " },
      { ...saved, q: "x".repeat(201) },
      { ...saved, role: "boss" },
      { ...saved, createdAt: "yesterday" },
    ]) {
      expect(SavedTranscriptSearch.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(SavedTranscriptSearches.safeParse([saved, saved]).success).toBe(false);
    const tooMany = Array.from({ length: SAVED_TRANSCRIPT_SEARCH_MAX + 1 }, (_, i) => ({
      ...saved,
      id: `saved_${i}`,
      name: `saved ${i}`,
    }));
    expect(SavedTranscriptSearches.safeParse(tooMany).success).toBe(false);
    // The cap is 20 (#107), not merely "whatever the constant says today".
    expect(SAVED_TRANSCRIPT_SEARCH_MAX).toBe(20);
  });

  it("round-trips a saved search with kind, tool-kind and date filters", () => {
    const filtered: SavedTranscriptSearch = {
      ...saved,
      id: "saved_2",
      name: "Gradle commands",
      q: "gradlew",
      kinds: ["tool_call"],
      toolKinds: ["command"],
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    };
    roundTrip(SavedTranscriptSearch, filtered);
    roundTrip(SavedTranscriptSearches, [saved, filtered]);
    for (const bad of [
      { ...filtered, kinds: ["bogus"] },
      { ...filtered, toolKinds: ["bogus"] },
      { ...filtered, from: "2026-03-01T00:00:00.000Z" },
    ]) {
      expect(SavedTranscriptSearch.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("requires names to be unique, ignoring case and surrounding whitespace (#107)", () => {
    const other = { ...saved, id: "saved_2", name: " webhook RETRIES " };
    expect(SavedTranscriptSearches.safeParse([saved, other]).success).toBe(false);
    const renamed = { ...saved, id: "saved_2", name: "Webhook retries in Billing" };
    expect(SavedTranscriptSearches.safeParse([saved, renamed]).success).toBe(true);
  });
});

describe("transcript search terms", () => {
  it("drops control characters, NUL included, and splits on whitespace", () => {
    expect(cleanSearchQuery(" cart\u0000hook\u0007 ")).toBe("cart hook");
    expect(searchTerms("cart\u0000hook cart\tHOOK")).toEqual(["cart", "hook", "HOOK"]);
    expect(searchTerms("\u0000\u001f")).toEqual([]);
  });

  it("puts accented letters in one form, so either spelling finds the other", () => {
    expect(searchTerms("café")).toEqual(["café"]);
  });

  it("folds case and accents for any script the index folds", () => {
    expect(foldSearchText("Prêt: ÉA build")).toBe("pret: ea build");
    expect(foldSearchText("Ångström ÇA")).toBe("angstrom ca");
    expect(foldSearchText("ΟΔΟΣ")).toBe("οδοσ");
    expect(foldSearchText("useCartHook")).toBe("usecarthook");
  });

  it("finds every term's ranges in the original text, ignoring case and accents", () => {
    const text = "Prêt: ÉA build, then éa again";
    const ranges = searchMatchRanges(text, ["pret", "ea"]);
    expect(ranges.map(([a, b]) => text.slice(a, b))).toEqual(["Prêt", "ÉA", "éa"]);
    // Overlapping terms merge; a missing term adds nothing.
    expect(searchMatchRanges("carthook", ["cart", "rtho", "zzz"])).toEqual([[0, 6]]);
    // Surrogate pairs stay whole.
    const emoji = "ship 🚀 it";
    expect(searchMatchRanges(emoji, ["🚀"]).map(([a, b]) => emoji.slice(a, b))).toEqual(["🚀"]);
  });
});
