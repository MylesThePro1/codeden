import { describe, expect, it } from "vitest";
import {
  MCP_TOOL_OUTPUT_BUDGET_CHARS,
  mcpTruncatedOutputPath,
  mcpTruncationNotice,
  ProviderCapabilities,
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
  });
});
