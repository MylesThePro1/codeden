import { describe, expect, it } from "vitest";
import { formToSpec, mcpFormValid, specToForm } from "@/components/agents/mcp-form";
import { MCP_PRESETS } from "@/components/agents/mcp-presets";

describe("MCP presets", () => {
  for (const preset of MCP_PRESETS) {
    it(`${preset.id} fills a valid form that saves back as its spec`, () => {
      const form = specToForm(preset.spec);
      expect(mcpFormValid(form)).toBe(true);
      expect(formToSpec(form, { supportsEnabled: true })).toEqual(preset.spec);
    });
  }

  it("Claude in Chrome is the claude stdio bridge under a name Claude Code doesn't reserve", () => {
    const preset = MCP_PRESETS.find((p) => p.id === "claude-in-chrome");
    expect(preset?.spec).toEqual({
      type: "stdio",
      command: "claude",
      args: ["--claude-in-chrome-mcp"],
    });
    expect(preset?.name).not.toBe("claude-in-chrome");
  });
});
