import { describe, expect, it } from "vitest";
import { nextPromptJumpIndex, promptJumpMatches } from "@/lib/prompt-jump";

describe("prompt jump", () => {
  it("finds prompts by text", () => {
    const items = [{ text: "fix the build" }, { text: "add tests" }, { text: "BUILD failed" }];
    expect(promptJumpMatches(items, "build")).toEqual([0, 2]);
  });

  it("returns empty for blank query", () => {
    expect(promptJumpMatches([{ text: "x" }], "  ")).toEqual([]);
  });

  it("cycles to next match", () => {
    const matches = [1, 4, 7];
    expect(nextPromptJumpIndex(matches, 1)).toBe(4);
    expect(nextPromptJumpIndex(matches, 7)).toBe(1);
    expect(nextPromptJumpIndex(matches, null)).toBe(1);
  });
});
