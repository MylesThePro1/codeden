import type { McpServerSpec } from "@codeden/contracts";

/** A named starting point for the Add MCP server form: what to save and how it connects. */
export interface McpPreset {
  id: string;
  label: string;
  /** One line on what the server does and what it needs, shown on hover. */
  description: string;
  /** The name it is saved under (a provider may reserve its own names). */
  name: string;
  spec: McpServerSpec;
}

/**
 * Known MCP servers, filled into the form by the Add MCP server dialog.
 *
 * Claude in Chrome is the stdio bridge Claude Code ships to its Chrome extension
 * (`claude --claude-in-chrome-mcp`). It is saved as `chrome` because Claude Code reserves the
 * name `claude-in-chrome` for its own dynamic server and skips a configured one with it. The
 * extension, its sign-in and the native-messaging host Claude Code installs are the user's;
 * CodeDen only writes the server entry.
 */
export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: "claude-in-chrome",
    label: "Claude in Chrome",
    description:
      "Browser tools through the Claude in Chrome extension; needs Claude Code and the extension connected",
    name: "chrome",
    spec: { type: "stdio", command: "claude", args: ["--claude-in-chrome-mcp"] },
  },
];
