import type { CreateRemoteAgentTokenResponse, RemoteAgentStatus } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpClient } from "@/lib/api/http-client";

const origin = "http://127.0.0.1:4317";
const status: RemoteAgentStatus = {
  enabled: false,
  allowRemote: false,
  networkEnabled: true,
  endpoint: "http://127.0.0.1:4317/remote/mcp",
  tokens: [],
};
const record: CreateRemoteAgentTokenResponse["record"] = {
  id: "token-1",
  label: "laptop",
  scopes: ["read"],
  createdAt: "2026-11-07T10:00:00.000Z",
  lastUsedAt: null,
  revokedAt: null,
};

afterEach(() => vi.restoreAllMocks());

describe("remote-agent HTTP API", () => {
  it("uses the routes and validates each response", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const method = init?.method ?? "GET";
      const json =
        method === "POST"
          ? { token: "cda_once", record }
          : method === "DELETE"
            ? { ...status, tokens: [{ ...record, revokedAt: record.createdAt }] }
            : status;
      return new Response(JSON.stringify(json), {
        headers: { "content-type": "application/json" },
        status: method === "POST" ? 201 : 200,
      });
    });
    const client = createHttpClient(origin);

    expect(await client.remoteAgents.status()).toEqual(status);
    expect(await client.remoteAgents.setPolicy({ enabled: true, allowRemote: false })).toEqual(
      status,
    );
    expect(await client.remoteAgents.createToken({ label: "laptop", scopes: ["read"] })).toEqual({
      token: "cda_once",
      record,
    });
    expect(await client.remoteAgents.revokeToken("token/1")).toEqual({
      ...status,
      tokens: [{ ...record, revokedAt: record.createdAt }],
    });

    expect(fetch.mock.calls.map(([url, init]) => [init?.method ?? "GET", String(url)])).toEqual([
      ["GET", `${origin}/api/remote-agents`],
      ["PUT", `${origin}/api/remote-agents`],
      ["POST", `${origin}/api/remote-agents/tokens`],
      ["DELETE", `${origin}/api/remote-agents/tokens/token%2F1`],
    ]);
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      enabled: true,
      allowRemote: false,
    });
  });
});
