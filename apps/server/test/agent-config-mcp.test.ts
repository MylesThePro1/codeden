import type { McpServerSpec } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { toNative, toSpec } from "../src/services/agent-config/mcp";

/** The preset registration shapes: Figma's hosted HTTP server and shadcn's npx stdio. */
const PRESETS: McpServerSpec[] = [
  { type: "http", url: "https://mcp.figma.com/mcp" },
  { type: "stdio", command: "npx", args: ["shadcn@latest", "mcp"] },
];

describe("MCP preset wiring", () => {
  it("writes each preset shape into both providers' native config and reads it back", () => {
    for (const spec of PRESETS) {
      for (const provider of ["claude", "codex"] as const) {
        const back = toSpec(provider, toNative(provider, spec));
        expect(back.type).toBe(spec.type);
        if (spec.type === "stdio" && back.type === "stdio") {
          expect(back.command).toBe(spec.command);
          expect(back.args).toEqual(spec.args);
        } else if (spec.type !== "stdio" && back.type !== "stdio") {
          expect(back.url).toBe(spec.url);
        }
      }
    }
  });

  it("writes the Figma HTTP preset as a URL for both providers", () => {
    const figma = PRESETS[0] as McpServerSpec & { type: "http" };
    expect(toNative("claude", figma)).toEqual({ type: "http", url: "https://mcp.figma.com/mcp" });
    expect(toNative("codex", figma)).toEqual({ url: "https://mcp.figma.com/mcp" });
  });
});
