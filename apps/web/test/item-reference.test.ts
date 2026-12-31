import { describe, expect, it } from "vitest";
import { detectTrigger } from "@/components/composer/trigger";
import {
  formatItemReference,
  ITEM_REFERENCE_MAX_CHARS,
  ITEM_REFERENCE_MAX_TOKENS,
  ITEM_SUGGESTION_LIMIT,
  itemBodyExcerpt,
  rankItemCandidates,
  type WorkItemCandidate,
} from "@/lib/item-reference";
import { estimateTokens } from "@/lib/thread-attach";

function candidate(
  kind: WorkItemCandidate["kind"],
  number: number,
  title: string,
  state = "open",
): WorkItemCandidate {
  return {
    kind,
    projectId: "p-storefront",
    number,
    title,
    state,
    url: `https://github.com/hearth-co/storefront/${kind === "issue" ? "issues" : "pull"}/${number}`,
  };
}

describe("# trigger detection", () => {
  it("opens at the start of a word or after whitespace", () => {
    expect(detectTrigger("#", 1)).toEqual({ kind: "item", query: "", start: 0 });
    expect(detectTrigger("#598", 4)).toEqual({ kind: "item", query: "598", start: 0 });
    expect(detectTrigger("please see #598", 15)).toEqual({
      kind: "item",
      query: "598",
      start: 11,
    });
    expect(detectTrigger("first line\n#142", 15)).toEqual({
      kind: "item",
      query: "142",
      start: 11,
    });
  });

  it("stays inert mid-word and inside a pasted URL", () => {
    expect(detectTrigger("C#", 2)).toBeNull();
    expect(detectTrigger("foo#1", 5)).toBeNull();
    expect(
      detectTrigger(
        "https://github.com/hearth-co/storefront/pull/58#discussion_r1",
        "https://github.com/hearth-co/storefront/pull/58#discussion_r1".length,
      ),
    ).toBeNull();
    expect(
      detectTrigger(
        "https://github.com/hearth-co/storefront#readme",
        "https://github.com/hearth-co/storefront#readme".length,
      ),
    ).toBeNull();
  });
});

describe("# candidate ranking", () => {
  const items = [
    candidate("issue", 598, "Improve checkout"),
    candidate("issue", 159, "Old issue"),
    candidate("issue", 5980, "Another checkout"),
    candidate("pr", 58, "Accessibility fixes"),
    candidate("issue", 60, "Fix #598 reference"),
  ];

  it("ranks number-prefix matches before title matches", () => {
    expect(rankItemCandidates(items, "59").map((c) => c.number)).toEqual([598, 5980, 60]);
    expect(rankItemCandidates(items, "598").map((c) => c.number)).toEqual([598, 5980, 60]);
    expect(rankItemCandidates(items, "access").map((c) => c.number)).toEqual([58]);
  });

  it("caps the list at eight candidates", () => {
    const many = Array.from({ length: 12 }, (_, i) => candidate("issue", i + 1, `Issue ${i + 1}`));
    expect(rankItemCandidates(many, "")).toHaveLength(ITEM_SUGGESTION_LIMIT);
    expect(rankItemCandidates(many, "")[0]?.number).toBe(1);
    expect(rankItemCandidates(many, "issue")).toHaveLength(ITEM_SUGGESTION_LIMIT);
  });
});

describe("# reference formatting", () => {
  it("names the item, its state and link, with a bounded body excerpt", () => {
    const issue = candidate("issue", 598, "Improve checkout", "closed");
    const block = formatItemReference(issue, "The checkout retries forever.\nSecond line.");

    expect(block).toContain("Referenced issue #598: Improve checkout");
    expect(block).toContain("State: closed");
    expect(block).toContain("Link: https://github.com/hearth-co/storefront/issues/598");
    expect(block).toContain("The checkout retries forever.");
    expect(block).not.toContain("[Truncated:");
    expect(block).toContain("--- End referenced issue ---");
  });

  it("truncates a long body at the attach cap", () => {
    const body = `${"A long sentence in the issue body.\n".repeat(500)}`;
    const excerpt = itemBodyExcerpt(body);

    expect(excerpt.truncated).toBe(true);
    expect(excerpt.text.length).toBeLessThanOrEqual(ITEM_REFERENCE_MAX_CHARS);
    expect(estimateTokens(excerpt.text)).toBeLessThanOrEqual(ITEM_REFERENCE_MAX_TOKENS);

    const block = formatItemReference(candidate("issue", 7, "Long body"), body);
    expect(block).toContain("[Truncated: body excerpt limited to ~2000 tokens");
    expect(block).not.toContain(body);
  });

  it("formats a pull request without a body excerpt", () => {
    const block = formatItemReference(
      candidate("pr", 58, "Accessibility fixes", "draft"),
      "body should be ignored",
    );
    expect(block).toContain("Referenced pull request #58: Accessibility fixes");
    expect(block).toContain("State: draft");
    expect(block).toContain("Link: https://github.com/hearth-co/storefront/pull/58");
    expect(block).not.toContain("body should be ignored");
    expect(block).toContain("--- End referenced pull request ---");
  });
});
