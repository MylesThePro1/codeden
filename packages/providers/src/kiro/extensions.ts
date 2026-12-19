import type { AcpExtensions } from "../acp/extensions";
import type { AcpToolCall } from "../acp/protocol";
import { str } from "../util/text";

type Params = Record<string, unknown>;

function record(value: unknown): Params | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Params)
    : undefined;
}

/**
 * The MCP server and tool a Kiro tool call belongs to, from Kiro's own metadata: the CLI V3
 * `_meta.kiro.mcpTool` envelope (version 1, host-resolved identity) or, on the legacy CLI v2
 * server, the flat `mcpToolIdentity`. Annotations in the envelope are untrusted hints and are
 * not read: CodeDen judges the call itself.
 */
export function kiroMcpTool(call: AcpToolCall): { server: string; tool: string } | undefined {
  const meta = record(call._meta);
  const kiro = record(meta?.kiro);
  const envelope = record(kiro?.mcpTool);
  if (envelope?.version === 1) {
    const identity = record(envelope.identity);
    const server = str(identity, "serverName");
    const tool = str(identity, "toolName");
    if (server && tool) return { server, tool };
  }
  const legacy = record(kiro?.mcpToolIdentity) ?? record(meta?.mcpToolIdentity);
  const server = str(legacy, "serverName") ?? str(legacy, "server");
  const tool = str(legacy, "toolName") ?? str(legacy, "tool");
  return server && tool ? { server, tool } : undefined;
}

/**
 * Kiro's ACP conventions. It reports MCP identities in `_meta`, which `mcpOf` only trusts for
 * calls of kind `other`: a command or an edit is judged as one whatever its title says.
 */
export const kiroExtensions: AcpExtensions = {
  toolCall(call) {
    const mcp = kiroMcpTool(call);
    return mcp ? { mcp } : undefined;
  },
};
