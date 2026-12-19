import { z } from "zod";
import { McpServerSpec } from "./agent-config";

/**
 * The MCP preset rail: named servers that fill the one registration shape
 * (`McpServerSpec`) in the Add MCP server dialog. A preset is only values - provider,
 * scope and name stay the user's choice - so the same preset works for every provider
 * and every workstream (web, Android, iOS, ...).
 */
export const McpPresetId = z.enum(["figma", "shadcn"]);
export type McpPresetId = z.infer<typeof McpPresetId>;

export const McpServerPreset = z.object({
  id: McpPresetId,
  /** Short name shown on the preset button and used as the default server name. */
  name: z.string().min(1),
  /** One line: what the server does and what it needs. */
  description: z.string().min(1),
  /** The provider-neutral registration shape the existing MCP editor writes. */
  spec: McpServerSpec,
});
export type McpServerPreset = z.infer<typeof McpServerPreset>;

/** The presets offered today, in display order. */
export const MCP_SERVER_PRESETS: readonly McpServerPreset[] = [
  {
    id: "figma",
    name: "figma",
    description:
      "Figma's hosted MCP server for design context and Code Connect. Sign in through your MCP client; CodeDen never handles Figma credentials.",
    spec: { type: "http", url: "https://mcp.figma.com/mcp" },
  },
  {
    id: "shadcn",
    name: "shadcn",
    description:
      "Browse, search and add components from shadcn registries. Runs the shadcn CLI through npx.",
    spec: { type: "stdio", command: "npx", args: ["shadcn@latest", "mcp"] },
  },
];
