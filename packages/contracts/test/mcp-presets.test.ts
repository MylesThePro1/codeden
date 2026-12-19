import { describe, expect, it } from "vitest";
import { MCP_SERVER_PRESETS, McpServerPreset } from "../src";

describe("MCP server presets", () => {
  it("every preset is a valid registration shape", () => {
    expect(MCP_SERVER_PRESETS.length).toBeGreaterThan(0);
    for (const preset of MCP_SERVER_PRESETS) {
      expect(McpServerPreset.parse(preset)).toEqual(preset);
    }
  });

  it("the Figma preset is the verified hosted HTTP endpoint", () => {
    expect(MCP_SERVER_PRESETS.find((p) => p.id === "figma")?.spec).toEqual({
      type: "http",
      url: "https://mcp.figma.com/mcp",
    });
  });

  it("the shadcn preset is the documented npx stdio command", () => {
    expect(MCP_SERVER_PRESETS.find((p) => p.id === "shadcn")?.spec).toEqual({
      type: "stdio",
      command: "npx",
      args: ["shadcn@latest", "mcp"],
    });
  });
});
