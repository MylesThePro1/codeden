import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MCP_TOOL_OUTPUT_BUDGET_CHARS,
  mcpTruncatedOutputPath,
  type RunnerCommandOf,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAlive, type RunningRunner, startRunner } from "../src";
import { LazyMcpHost, type LazyServerSpec } from "../src/mcp/lazy-host";
import { testMcpServer } from "../src/mcp/server-test";
import { McpToolCache } from "../src/mcp/tool-cache";
import { removeDir, TestServer, tempDir, waitUntil, write } from "./helpers";

/** A stdio MCP server that records every spawn (its pid) in `FIXTURE_PIDFILE`. */
const FIXTURE = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.env.FIXTURE_PIDFILE) appendFileSync(process.env.FIXTURE_PIDFILE, process.pid + "\\n");
const tools = [
  { name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
  { name: "big", description: "Big text", inputSchema: { type: "object", properties: { count: { type: "number" } } } },
  { name: "pid", description: "Own pid", inputSchema: { type: "object", properties: {} } },
];
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1.0.0" } } });
  } else if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
  } else if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools } });
  } else if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    const text = name === "big" ? "b".repeat(args.count ?? 100000) : name === "pid" ? String(process.pid) : String(args.text ?? "");
    send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
  } else {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
  }
});
process.stdin.on("end", () => process.exit(0));
`;

function pidLines(file: string): number[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => Number(line));
}

interface RpcResult {
  status: number;
  body: {
    result?: { content?: Array<{ type: string; text?: string }>; tools?: unknown[] };
    error?: { message: string };
  } | null;
}

async function rpc(
  host: LazyMcpHost,
  sessionId: string,
  name: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<RpcResult> {
  const response = await host.handle(
    new Request(`http://127.0.0.1/mcp/lazy/${sessionId}/${name}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    sessionId,
    name,
  );
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const callText = (r: RpcResult): string => r.body?.result?.content?.[0]?.text ?? "";

describe("lazy MCP host (#92)", () => {
  let home: string;
  let work: string;
  let artifacts: string;
  let script: string;
  let pidfile: string;
  let cache: McpToolCache;
  let host: LazyMcpHost;
  let spec: LazyServerSpec;

  beforeEach(() => {
    home = tempDir("codeden-lazy-home-");
    work = tempDir("codeden-lazy-work-");
    artifacts = tempDir("codeden-lazy-artifacts-");
    script = join(home, "fixture.mjs");
    write(home, "fixture.mjs", FIXTURE);
    pidfile = join(home, "pids.txt");
    cache = new McpToolCache(home);
    host = new LazyMcpHost({ cache, clientVersion: "test" });
    spec = {
      name: "fixture",
      command: process.execPath,
      args: [script],
      env: { FIXTURE_PIDFILE: pidfile },
      cwd: work,
      artifactsDir: artifacts,
    };
  });

  afterEach(async () => {
    await host.closeAll();
    removeDir(home);
    removeDir(work);
    removeDir(artifacts);
  });

  it("does not spawn until the first tool call; tools/list answers from the warmed cache", async () => {
    cache.save(spec, [{ name: "pid", inputSchema: { type: "object" } }]);
    const token = host.register("s1", spec);

    const init = await rpc(host, "s1", "fixture", token, "initialize", {
      protocolVersion: "2025-06-18",
    });
    expect(init.status).toBe(200);
    const list = await rpc(host, "s1", "fixture", token, "tools/list");
    expect(list.body?.result?.tools).toEqual([{ name: "pid", inputSchema: { type: "object" } }]);
    // Process count before any call: zero.
    expect(host.pidOf("s1", "fixture")).toBeNull();
    expect(pidLines(pidfile)).toEqual([]);

    const called = await rpc(host, "s1", "fixture", token, "tools/call", { name: "pid" });
    const pid = host.pidOf("s1", "fixture");
    expect(pid).not.toBeNull();
    expect(isAlive(pid ?? -1)).toBe(true);
    expect(callText(called)).toBe(String(pid));
    // Process count after the first call: exactly one.
    expect(pidLines(pidfile)).toEqual([pid ?? -1]);

    // Explicitly loaded (already running) servers are unaffected: no respawn on the next call.
    const again = await rpc(host, "s1", "fixture", token, "tools/call", { name: "pid" });
    expect(callText(again)).toBe(String(pid));
    expect(pidLines(pidfile)).toEqual([pid ?? -1]);
  });

  it("spawns for tools/list when no cache listing exists, then caches it", async () => {
    const token = host.register("s2", spec);
    const list = await rpc(host, "s2", "fixture", token, "tools/list");
    expect(host.pidOf("s2", "fixture")).not.toBeNull();
    expect(list.body?.result?.tools).toHaveLength(3);
    expect(cache.read(spec)).toHaveLength(3);
  });

  it("truncates an over-budget result with a notice naming the full output file", async () => {
    const token = host.register("s3", spec);
    const called = await rpc(host, "s3", "fixture", token, "tools/call", {
      name: "big",
      arguments: { count: 100_000 },
    });
    const text = callText(called);
    expect(text.startsWith("[CodeDen truncated this tool result")).toBe(true);
    expect(text).toContain("of 100000 characters");
    expect(text.length).toBeLessThan(MCP_TOOL_OUTPUT_BUDGET_CHARS + 1_000);
    const path = mcpTruncatedOutputPath(text) ?? "";
    expect(path).not.toBe("");
    expect(path.startsWith(join(artifacts, "mcp-output"))).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("b".repeat(100_000));

    const small = await rpc(host, "s3", "fixture", token, "tools/call", {
      name: "echo",
      arguments: { text: "hello" },
    });
    expect(callText(small)).toBe("hello");
  });

  it("leaves results whole when the provider has no output budget", async () => {
    const token = host.register("s4", spec, Number.POSITIVE_INFINITY);
    const called = await rpc(host, "s4", "fixture", token, "tools/call", {
      name: "big",
      arguments: { count: 50_000 },
    });
    expect(callText(called)).toBe("b".repeat(50_000));
    const folder = join(artifacts, "mcp-output");
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
  });

  it("idle-closes a started server and starts a fresh one on the next call", async () => {
    const idleHost = new LazyMcpHost({ cache, clientVersion: "test", idleTimeoutMs: 300 });
    try {
      const token = idleHost.register("s5", spec);
      const first = await rpc(idleHost, "s5", "fixture", token, "tools/call", { name: "pid" });
      const firstPid = Number(callText(first));
      expect(isAlive(firstPid)).toBe(true);
      await waitUntil(() => idleHost.pidOf("s5", "fixture") === null && !isAlive(firstPid), 30_000);
      const second = await rpc(idleHost, "s5", "fixture", token, "tools/call", { name: "pid" });
      expect(callText(second), JSON.stringify(second.body)).not.toBe("");
      const secondPid = Number(callText(second));
      expect(secondPid).not.toBe(firstPid);
      expect(pidLines(pidfile)).toEqual([firstPid, secondPid]);
    } finally {
      await idleHost.closeAll();
    }
  });

  it("the MCP Test action warms the cache without leaving a server running", async () => {
    const result = await testMcpServer({
      spec: {
        type: "stdio",
        command: process.execPath,
        args: [script],
        env: { FIXTURE_PIDFILE: pidfile },
      },
      cwd: work,
      expandEnv: false,
      clientVersion: "test",
      toolCache: cache,
    });
    expect(result.ok).toBe(true);
    const [testPid] = pidLines(pidfile);
    expect(testPid).toBeDefined();
    await waitUntil(() => !isAlive(testPid ?? -1));
    expect(cache.read(spec)).toHaveLength(3);

    // The explicitly loaded listing serves tools/list with no new process.
    const token = host.register("s6", spec);
    const list = await rpc(host, "s6", "fixture", token, "tools/list");
    expect(list.body?.result?.tools).toHaveLength(3);
    expect(host.pidOf("s6", "fixture")).toBeNull();
    expect(pidLines(pidfile)).toEqual([testPid]);
  });

  it("refuses a wrong token and an unknown session", async () => {
    host.register("s7", spec);
    expect((await rpc(host, "s7", "fixture", "wrong-token", "ping")).status).toBe(401);
    expect((await rpc(host, "nobody", "fixture", "whatever", "ping")).status).toBe(404);
    expect(pidLines(pidfile)).toEqual([]);
  });
});

describe("lazy MCP through a runner session (#92)", () => {
  let home: string;
  let runner: RunningRunner;
  let server: TestServer;
  let pidfile: string;

  beforeEach(async () => {
    home = tempDir("codeden-lazy-runner-");
    write(home, "fixture.mjs", FIXTURE);
    pidfile = join(home, "pids.txt");
    runner = await startRunner({ home, enableFakeProvider: true });
    server = await TestServer.attach(runner);
  });

  afterEach(async () => {
    await server.close();
    await runner.close();
    removeDir(home);
  });

  const startFixtureSession = (sessionId: string): RunnerCommandOf<"session.start"> => ({
    name: "session.start",
    sessionId,
    providerId: "fake",
    options: {
      sessionId,
      role: "agent",
      cwd: home,
      autonomy: "auto",
      mcpServers: [
        {
          transport: "stdio",
          name: "fixture",
          command: process.execPath,
          args: [join(home, "fixture.mjs")],
          env: { FIXTURE_PIDFILE: pidfile },
        },
        {
          transport: "http",
          name: "codeden",
          url: "http://127.0.0.1:1/mcp",
          headers: { Authorization: "Bearer session-token" },
        },
      ],
      additionalDirectories: [],
      planMode: false,
    },
  });

  const lazyPost = (sessionId: string) =>
    fetch(`http://127.0.0.1:${runner.port}/mcp/lazy/${sessionId}/fixture`, {
      method: "POST",
      headers: { authorization: "Bearer wrong", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} }),
    });

  it("registers the lazy endpoint at session start but spawns nothing until called", async () => {
    await server.request(startFixtureSession("lazy1"));
    // Process count after session start: zero — the endpoint exists (401, not 404)…
    expect(pidLines(pidfile)).toEqual([]);
    expect((await lazyPost("lazy1")).status).toBe(401);

    await server.request({ name: "session.stop", sessionId: "lazy1" });
    // …and is gone with the session, still without ever spawning.
    expect((await lazyPost("lazy1")).status).toBe(404);
    expect(pidLines(pidfile)).toEqual([]);
  });
});
