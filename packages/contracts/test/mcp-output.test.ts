import { describe, expect, it } from "vitest";
import {
  MCP_TOOL_OUTPUT_BUDGET_CHARS,
  MCP_TOOL_OUTPUT_TOTAL_CHARS,
  mcpTruncatedOutputPath,
  mcpTruncationNotice,
  ProviderCapabilities,
  sliceToolTextForBudget,
} from "../src";

function roundTrip<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  const first = schema.parse(value);
  const second = schema.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return second;
}

const capabilities = {
  resume: true,
  steer: false,
  interrupt: true,
  approvals: true,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: false,
  planMode: false,
  reasoningEffort: false,
  mcp: true,
  skills: false,
};

describe("lazy MCP output budget contracts (#92)", () => {
  it("keeps mcpLazyStart and mcpOutputBudget optional on capabilities (absent counts as false)", () => {
    const parsed = ProviderCapabilities.parse(capabilities);
    expect(parsed.mcpLazyStart).toBeUndefined();
    expect(parsed.mcpOutputBudget).toBeUndefined();
    const flagged = roundTrip(ProviderCapabilities, {
      ...capabilities,
      mcpLazyStart: true,
      mcpOutputBudget: true,
    });
    expect(flagged.mcpLazyStart).toBe(true);
    expect(flagged.mcpOutputBudget).toBe(true);
  });

  it("names the full output in a truncation notice and finds it again", () => {
    const path = "C:\\Users\\John Smith\\.codeden\\artifacts\\s1\\mcp-output\\big-echo.txt";
    const notice = mcpTruncationNotice({
      budgetChars: MCP_TOOL_OUTPUT_BUDGET_CHARS,
      fullChars: 100_000,
      path,
    });
    expect(notice).toContain(`${MCP_TOOL_OUTPUT_BUDGET_CHARS} of 100000 characters`);
    const text = `${notice}\n\n${"x".repeat(100)}`;
    expect(mcpTruncatedOutputPath(text)).toBe(path);
  });

  it("finds no output in text a lazy host never truncated", () => {
    expect(mcpTruncatedOutputPath("ordinary tool output")).toBeUndefined();
    expect(mcpTruncatedOutputPath("")).toBeUndefined();
    expect(MCP_TOOL_OUTPUT_BUDGET_CHARS).toBeGreaterThan(0);
    expect(MCP_TOOL_OUTPUT_TOTAL_CHARS).toBeGreaterThan(MCP_TOOL_OUTPUT_BUDGET_CHARS);
  });

  it("cuts at the budget without splitting a surrogate pair (emoji) or CJK text", () => {
    const budget = MCP_TOOL_OUTPUT_BUDGET_CHARS;
    // The emoji straddles the cut: 31999 ASCII chars, then a 2-unit emoji at the boundary.
    const emojiText = `${"a".repeat(budget - 1)}\u{1F600}${"b".repeat(100)}`;
    const cut = sliceToolTextForBudget(emojiText, budget);
    expect(cut).toBe("a".repeat(budget - 1));
    expect(hasLoneSurrogate(cut)).toBe(false);
    // An emoji that fits whole stays whole; CJK (1 unit each) cuts cleanly at the budget.
    expect(
      sliceToolTextForBudget(`${"a".repeat(budget - 2)}\u{1F600}${"b".repeat(10)}`, budget),
    ).toBe(`${"a".repeat(budget - 2)}\u{1F600}`);
    expect(sliceToolTextForBudget("漢".repeat(budget + 50), budget)).toBe("漢".repeat(budget));
    expect(sliceToolTextForBudget("short", budget)).toBe("short");
  });
});

/** True when any high surrogate is not followed by a low one, or a low stands alone. */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}
