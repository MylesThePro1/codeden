import { AcpAgentSetting } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ACP_AGENT_PRESETS } from "@/components/settings/acp-agent-presets";

describe("ACP agent presets", () => {
  it("Gemini CLI fills a valid registration that starts its ACP server", () => {
    const gemini = ACP_AGENT_PRESETS.find((preset) => preset.agent.id === "gemini");
    expect(gemini).toBeDefined();
    expect(gemini?.name).toBe("Gemini CLI");
    expect(AcpAgentSetting.safeParse({ ...gemini?.agent, envKeys: [] }).success).toBe(true);
    expect(gemini?.agent.command).toBe("gemini");
    expect(gemini?.agent.args).toEqual(["--acp"]);
  });

  it("gives each preset its own provider id", () => {
    const ids = ACP_AGENT_PRESETS.map((preset) => preset.agent.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
