import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { testMcpServer } from "../src/mcp/server-test";

/**
 * A fake remote MCP server over Streamable HTTP: the transport CodeDen's MCP test uses for
 * `http` specs. Stateless - one server and transport per request, as the SDK documents.
 */
async function startFakeRemote(): Promise<{ url: string; close: () => Promise<void> }> {
  const http = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "No" } }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const mcp = new McpServer({ name: "fake-remote", version: "1.0.0" });
    mcp.tool("whoami", "Who the connected account is", async () => ({
      content: [{ type: "text", text: "fake" }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise((resolve) => http.close(() => resolve())),
  };
}

describe("MCP HTTP server test", () => {
  it("connects to a remote HTTP MCP server and lists its tools", async () => {
    const fake = await startFakeRemote();
    try {
      const result = await testMcpServer({
        spec: { type: "http", url: fake.url },
        expandEnv: false,
        clientVersion: "test",
        timeoutMs: 20_000,
      });
      if (!result.ok) throw new Error(`expected a connection, got: ${result.error}`);
      expect(result.server.name).toBe("fake-remote");
      expect(result.tools.map((tool) => tool.name)).toEqual(["whoami"]);
    } finally {
      await fake.close();
    }
  }, 30_000);
});
