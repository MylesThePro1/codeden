import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CreateRemoteAgentTokenResponse,
  type RemoteAgentStatus,
  RemoteAgentTokenRecord,
} from "@codeden/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { remoteAccessRefusal } from "../src/remote/mcp";
import { remoteApprovalRefusal } from "../src/remote/tools";
import { isLoopbackOnly } from "../src/security";
import { removeTree } from "./support/remove-tree";

const TOKEN = "r".repeat(64);
let home: string;
let server: RunningServer;
let logs: string[];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-remote-agents-"));
  logs = [];
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: home,
    log: (message) => logs.push(message),
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const call = async (method: string, path: string, body?: unknown, bearer = TOKEN) => {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) as unknown };
};

const status = async () => (await call("GET", "/remote-agents")).json() as RemoteAgentStatus;

const enable = async () => {
  const res = await call("PUT", "/remote-agents", { enabled: true });
  expect(res.status).toBe(200);
};

const createToken = async (label: string, scopes: string[]) => {
  const res = await call("POST", "/remote-agents/tokens", { label, scopes });
  expect(res.status).toBe(201);
  return CreateRemoteAgentTokenResponse.parse(res.json());
};

const initialize = (bearer?: string) =>
  fetch(`${server.url}/remote/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    }),
  });

async function connect(bearer: string): Promise<Client> {
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${server.url}/remote/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
    }),
  );
  return client;
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as Array<{ type: string; text: string }>)[0]?.text ?? "";

describe("remote agent tokens", () => {
  it("is off by default and the install token is never a remote agent token", async () => {
    const initial = await status();
    expect(initial).toMatchObject({ enabled: false, allowRemote: false, tokens: [] });
    expect((await initialize()).status).toBe(403);
    expect((await initialize(TOKEN)).status).toBe(403);

    await enable();
    expect((await initialize()).status).toBe(401);
    expect((await initialize(TOKEN)).status).toBe(401);
    expect((await initialize("cda_not-a-real-token")).status).toBe(401);
  });

  it("creates a token once, keeps only its hash, lists it without the secret and revokes it", async () => {
    await enable();
    const { token, record } = await createToken("phone-claude", ["read"]);
    expect(token.startsWith("cda_")).toBe(true);
    expect(record).toMatchObject({ label: "phone-claude", scopes: ["read"], lastUsedAt: null });

    const listed = await status();
    expect(listed.tokens).toEqual([record]);
    expect(JSON.stringify(listed)).not.toContain(token);

    // At rest: the hash, never the secret (and never in the logs).
    const file = readFileSync(server.paths.remoteAgents, "utf8");
    expect(file).not.toContain(token);
    const stored = RemoteAgentTokenRecord.parse(
      (JSON.parse(file) as { tokens: unknown[] }).tokens[0],
    );
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(logs.join("\n")).not.toContain(token);

    // A use notes lastUsedAt.
    await initialize(token);
    expect((await status()).tokens[0]?.lastUsedAt).not.toBeNull();

    expect((await call("DELETE", `/remote-agents/tokens/${record.id}`)).status).toBe(200);
    expect((await status()).tokens[0]?.revokedAt).not.toBeNull();
    expect((await initialize(token)).status).toBe(401);
    expect((await call("DELETE", `/remote-agents/tokens/${record.id}`)).status).toBe(404);
  });

  it("gives a read token the read tools only, and refuses control tools server-side", async () => {
    await enable();
    const { token } = await createToken("phone-read", ["read"]);
    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "list_projects",
      "get_project_status",
      "list_sessions",
      "get_session",
      "get_pr_status",
      "list_inbox",
    ]);
    for (const name of ["resolve_approval", "answer_question", "send_session_message"]) {
      const result = await client.callTool({ name, arguments: {} });
      expect(result.isError, name).toBe(true);
      expect(text(result)).toContain("control scope");
    }
    await client.close();
  });

  it("lets a control token read too, and reach the inbox rail", async () => {
    await enable();
    const { token } = await createToken("phone-control", ["control"]);
    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "list_projects",
      "get_project_status",
      "list_sessions",
      "get_session",
      "get_pr_status",
      "list_inbox",
      "resolve_approval",
      "answer_question",
      "send_session_message",
    ]);
    const inbox = await client.callTool({ name: "list_inbox", arguments: {} });
    expect(inbox.isError).toBeFalsy();
    expect(JSON.parse(text(inbox))).toEqual({ count: 0, items: [] });
    // Reaches the real inbox service (so the scope check passed), which has no such item.
    const missing = await client.callTool({
      name: "resolve_approval",
      arguments: { inboxItemId: "inbox:nope", decision: "allow_once" },
    });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("No inbox item");
    await client.close();
  });

  it("never lets a token mint, list or revoke tokens", async () => {
    await enable();
    const { token } = await createToken("phone-control", ["control"]);
    expect((await call("GET", "/remote-agents", undefined, token)).status).toBe(401);
    expect(
      (await call("POST", "/remote-agents/tokens", { label: "x", scopes: ["control"] }, token))
        .status,
    ).toBe(401);
    expect((await call("DELETE", "/remote-agents/tokens/anything", undefined, token)).status).toBe(
      401,
    );
    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(tools.some((t) => t.name.includes("token"))).toBe(false);
    await client.close();
  });
});

describe("remote agent policy", () => {
  it("keeps token management and the remote endpoint's rules where they belong", () => {
    // The management API is hidden from other devices, subpaths included.
    expect(isLoopbackOnly(new Set(["/api/remote-agents"]), "/api/remote-agents")).toBe(true);
    expect(isLoopbackOnly(new Set(["/api/remote-agents"]), "/api/remote-agents/tokens/abc")).toBe(
      true,
    );
    expect(isLoopbackOnly(new Set(["/api/remote-agents"]), "/api/snapshot")).toBe(false);

    // The endpoint needs the switch; other devices need the explicit allowance.
    const off = { enabled: false, allowRemote: false };
    const on = { enabled: true, allowRemote: false };
    const allowed = { enabled: true, allowRemote: true };
    expect(remoteAccessRefusal(off, false)).toBeDefined();
    expect(remoteAccessRefusal(on, false)).toBeUndefined();
    expect(remoteAccessRefusal(on, true)).toBeDefined();
    expect(remoteAccessRefusal(allowed, true)).toBeUndefined();
  });

  it("refuses approvals for secrets, and ones it can no longer check", () => {
    const base = {
      kind: "approval_request" as const,
      id: "i1",
      status: "in_progress" as const,
      requestId: "r1",
      title: "Read credentials",
      options: ["allow_once", "deny"] as ("allow_once" | "deny")[],
    };
    expect(remoteApprovalRefusal(undefined)).toContain("cannot be checked");
    expect(remoteApprovalRefusal({ ...base, action: "secrets" })).toContain("secrets");
    expect(remoteApprovalRefusal({ ...base, action: "command" })).toBeNull();
  });
});
