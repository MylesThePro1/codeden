import type { McpServerConfig } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { OpenCodeClient, OpenCodeHttpError } from "../src/opencode/client";
import { MCP_RETRY_TIMEOUT_MS, registerSessionMcp } from "../src/opencode/config";

const servers = [
  { transport: "http", name: "codeden", url: "http://127.0.0.1:1/mcp", headers: {} },
] as unknown as McpServerConfig[];

/** A client whose `put` fails with each error in turn, then answers. */
function failing(...errors: Error[]) {
  const deadlines: Array<number | undefined> = [];
  const put = async <T>(_path: string, _body?: unknown, timeoutMs?: number): Promise<T> => {
    deadlines.push(timeoutMs);
    const error = errors.shift();
    if (error) throw error;
    return undefined as T;
  };
  return { put, deadlines };
}
const slow = () => new OpenCodeHttpError(0, "PUT failed: timeout", undefined, true);

describe("registering a session's MCP servers on a busy machine", () => {
  it("asks once more, with longer, after running out of time", async () => {
    const client = failing(slow());
    await registerSessionMcp(client, "/w", servers);
    expect(client.deadlines).toEqual([undefined, MCP_RETRY_TIMEOUT_MS]);
  });

  it("gives up after the second timeout, and at once on any other failure", async () => {
    await expect(registerSessionMcp(failing(slow(), slow()), "/w", servers)).rejects.toThrow(
      "timeout",
    );
    const refused = failing(new OpenCodeHttpError(500, "broken"));
    await expect(registerSessionMcp(refused, "/w", servers)).rejects.toThrow("broken");
    expect(refused.deadlines).toHaveLength(1);
  });

  it("tells its own timeout from the caller's abort", async () => {
    const { createServer } = await import("node:http");
    const server = createServer(() => undefined);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const client = new OpenCodeClient(`http://127.0.0.1:${port}`, "p", 100);
    try {
      await expect(client.put("/x")).rejects.toMatchObject({ timedOut: true });
      await expect(client.get("/x", AbortSignal.abort())).rejects.toMatchObject({
        timedOut: false,
      });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
