import { MCP_SERVER_PRESETS } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { toNative, toSpec } from "../src/services/agent-config/mcp";

describe("MCP preset wiring", () => {
  it("writes every preset into both providers' native shapes and reads it back", () => {
    for (const preset of MCP_SERVER_PRESETS) {
      for (const provider of ["claude", "codex"] as const) {
        const back = toSpec(provider, toNative(provider, preset.spec));
        expect(back.type).toBe(preset.spec.type);
        if (preset.spec.type === "stdio" && back.type === "stdio") {
          expect(back.command).toBe(preset.spec.command);
          expect(back.args).toEqual(preset.spec.args);
        } else if (preset.spec.type !== "stdio" && back.type !== "stdio") {
          expect(back.url).toBe(preset.spec.url);
        }
      }
    }
  });

  it("writes the Figma HTTP preset as a URL for both providers", () => {
    const figma = MCP_SERVER_PRESETS.find((p) => p.id === "figma");
    expect(figma).toBeDefined();
    if (!figma) return;
    expect(toNative("claude", figma.spec)).toEqual({
      type: "http",
      url: "https://mcp.figma.com/mcp",
    });
    expect(toNative("codex", figma.spec)).toEqual({ url: "https://mcp.figma.com/mcp" });
  });
});
