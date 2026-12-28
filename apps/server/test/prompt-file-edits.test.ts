import { describe, expect, it } from "vitest";
import { agentPrompt, codedenSystemPrompt } from "../src/mcp/prompt";
import { builderPrompt, reviewerPrompt } from "../src/services/factory/prompts";
import { lensPrompt, scoutPlanPrompt } from "../src/services/factory/prompts-scout";
import { rolePrompt } from "../src/services/orchestration/prompts";

/**
 * Inline edit scripts and variable-path writes stop for the user's approval at every level
 * (#774), so every prompt that carries CodeDen's home rule also tells the agent to edit with
 * its file tool and write literal paths.
 */
describe("prompts tell agents how to avoid false approval asks", () => {
  const session = {
    role: "agent",
    startedBy: { kind: "user", id: undefined },
    worktreePath: "/wt/a",
    autonomy: "unrestricted",
  } as const;

  const item = {
    id: "i1",
    source: "issue",
    area: null,
    type: "bug",
    title: "Crash on save",
    summary: "Saving an empty task crashes.",
    acceptanceCriteria: ["Saving an empty task works"],
    issue: { number: 7, url: "https://github.com/acme/app/issues/7", title: "Crash on save" },
    investigation: null,
    pr: { number: 9, url: "https://github.com/acme/app/pull/9", state: "open" },
  } as never;

  const prompts: readonly [string, string][] = [
    ["agent session", agentPrompt(session, null)],
    ["pm", codedenSystemPrompt({ ...session, role: "pm" }, null)],
    ["orchestrator", rolePrompt("orchestrator")],
    ["builder", builderPrompt(item, "v")],
    ["reviewer", reviewerPrompt(item, "v", null, null, false)],
    [
      "scout",
      scoutPlanPrompt({
        round: 1,
        vision: "v",
        defaultBranch: "main",
        areas: ["bugs"],
        maxLenses: 1,
        maxIssues: 3,
        known: [],
        firstRound: true,
      }),
    ],
    [
      "area reviewer",
      lensPrompt({
        area: "bugs",
        focus: "f",
        vision: "v",
        defaultBranch: "main",
        known: [],
        firstRun: false,
      }),
    ],
  ];

  it.each(prompts)("%s carries the file-tool edits rule", (_name, text) => {
    expect(text).toMatch(/Edit files with your file-editing tool/);
    expect(text).toMatch(/no variables, no `cd \$var`/);
  });
});
