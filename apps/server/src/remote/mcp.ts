import { CODEDEN_VERSION, remoteAgentAllows } from "@codeden/contracts";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { invalidInputMessage } from "../mcp/registry";
import type { AppServices } from "../services/container";
import type { RemoteAgentStore } from "./store";
import { type AnyRemoteTool, REMOTE_TOOLS } from "./tools";

export interface RemoteMcpDeps {
  store: RemoteAgentStore;
  services: AppServices;
  log?: (message: string) => void;
}

/** What the handler needs to know about the caller, from the HTTP layer. */
export interface RemoteMcpRequestOptions {
  /** The caller came from another device (never just a forwarding header). */
  remote: boolean;
}

/** Why remote agent access is refused before any token is looked at, or undefined. */
export function remoteAccessRefusal(
  store: Pick<RemoteAgentStore, "enabled" | "allowRemote">,
  remote: boolean,
): { status: 403; message: string } | undefined {
  if (!store.enabled) {
    return {
      status: 403,
      message: "Remote agent access is off. Turn it on in CodeDen on the computer.",
    };
  }
  if (remote && !store.allowRemote) {
    return {
      status: 403,
      message:
        'Remote agent access from other devices is off. Allow it in CodeDen on the computer (it is the "I understand" for using tokens over a network).',
    };
  }
  return undefined;
}

function jsonRpcError(status: number, message: string, headers: Record<string, string> = {}) {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }),
    { status, headers: { "content-type": "application/json", ...headers } },
  );
}

function bearerOf(request: Request): string | undefined {
  const auth = request.headers.get("authorization") ?? "";
  return /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "").trim() : undefined;
}

/** One listed tool, with its JSON schema. */
function describeTool(tool: AnyRemoteTool) {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.input, { io: "input" }) as Record<
    string,
    unknown
  >;
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: { ...schema, type: "object" as const },
  };
}

/** Answers one MCP HTTP request from an external agent: `/remote/mcp` (#176). */
export type RemoteMcpHandler = (
  request: Request,
  opts: RemoteMcpRequestOptions,
) => Promise<Response>;

/**
 * The remote agent MCP endpoint (#176): Streamable HTTP in stateless mode, one MCP server and
 * transport per request, authenticated by a scoped `cda_` token instead of the install token
 * or a session's MCP token. Tools are filtered by the token's scopes when listed and checked
 * again when called, so a read token can never reach a control tool. The install token is
 * never accepted here, and these tokens are never accepted by the HTTP API: only the
 * local-only management routes verify them, through the same store.
 */
export function createRemoteMcpHandler(deps: RemoteMcpDeps): RemoteMcpHandler {
  return async (request, opts) => {
    const refusal = remoteAccessRefusal(deps.store, opts.remote);
    if (refusal) return jsonRpcError(refusal.status, refusal.message);
    const token = deps.store.verify(bearerOf(request));
    if (!token) {
      return jsonRpcError(401, "Missing or invalid CodeDen agent token", {
        "www-authenticate": 'Bearer realm="codeden"',
      });
    }
    if (request.method !== "POST") {
      return jsonRpcError(405, "Method not allowed (stateless endpoint)", { allow: "POST" });
    }

    const allowed = REMOTE_TOOLS.filter((tool) => remoteAgentAllows(token.scopes, tool.scope));
    const server = new Server(
      { name: "codeden", version: CODEDEN_VERSION },
      {
        capabilities: { tools: { listChanged: false } },
        instructions:
          "CodeDen on the owner's computer. You act for the owner with a scoped token: read the project's status, sessions, pull requests and inbox, and (with control scope) resolve approvals and questions and message sessions. Approvals asking for secrets, protected areas and CodeDen's own files stay with the owner.",
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: allowed.map(describeTool),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const args = req.params.arguments ?? {};
      const tool = allowed.find((t) => t.name === req.params.name);
      if (!tool) {
        const known = REMOTE_TOOLS.find((t) => t.name === req.params.name);
        return {
          content: [
            {
              type: "text" as const,
              text: known
                ? `${known.name} needs the control scope; this token cannot call it.`
                : `Unknown tool: ${req.params.name}`,
            },
          ],
          isError: true,
        };
      }
      const parsed = tool.input.safeParse(args);
      if (!parsed.success) {
        return {
          content: [
            { type: "text" as const, text: invalidInputMessage(tool.name, parsed.error, args) },
          ],
          isError: true,
        };
      }
      try {
        const result = await tool.handler(parsed.data, { services: deps.services, token });
        return {
          content: [
            {
              type: "text" as const,
              text: typeof result === "string" ? result : JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            { type: "text" as const, text: error instanceof Error ? error.message : String(error) },
          ],
          isError: true,
        };
      }
    });

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    request.signal.addEventListener("abort", () => void server.close(), { once: true });
    try {
      return await transport.handleRequest(request);
    } catch (error) {
      deps.log?.(`remote agent mcp: ${error instanceof Error ? error.message : String(error)}`);
      return jsonRpcError(500, "Internal error");
    }
  };
}
