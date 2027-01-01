import { describe, expect, it } from "vitest";
import { agentPrompt } from "../src/mcp/prompt";

describe("agent instructions forbid searches outside the workspace (#638)", () => {
  const session = {
    role: "agent",
    startedBy: { kind: "user", id: undefined },
    worktreePath: "/wt/a",
    autonomy: "unrestricted",
  } as const;

  it("tells the agent to search only its workspace and names the search tools", () => {
    const prompt = agentPrompt(session, null);
    expect(prompt).toMatch(/Search only inside your workspace/);
    for (const tool of ["find", "grep", "rg", "fd", "ls", "du", "tree"]) {
      expect(prompt).toContain(`\`${tool}\``);
    }
    expect(prompt).toMatch(/stopped/);
  });
});
