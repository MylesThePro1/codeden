import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  MCP_TOOL_OUTPUT_BUDGET_CHARS,
  MCP_TOOL_OUTPUT_TOTAL_CHARS,
  mcpTruncatedOutputPath,
  type RunnerCommandOf,
  type SessionOptions,
} from "@codeden/contracts";
import { type ProviderAdapter, ProviderRegistry, type ProviderSession } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAlive, type RunningRunner, startRunner } from "../src";
import { LazyMcpHost, type LazyServerSpec } from "../src/mcp/lazy-host";
import { testMcpServer } from "../src/mcp/server-test";
import { McpToolCache } from "../src/mcp/tool-cache";
import { killTreeAndOrphans } from "../src/process/tree";
import { SessionHost } from "../src/session-host";
import { removeDir, TestServer, tempDir, waitUntil, write } from "./helpers";

/** A stdio MCP server that records every spawn (its pid) in `FIXTURE_PIDFILE`. */
const FIXTURE = `
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.env.FIXTURE_PIDFILE) appendFileSync(process.env.FIXTURE_PIDFILE, process.pid + "\\n");
const hang = process.env.FIXTURE_MODE === "hang";
if (hang && process.env.FIXTURE_GRANDCHILD_FILE) {
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(process.env.FIXTURE_GRANDCHILD_FILE, String(grandchild.pid));
}
const tools = [
  { name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
  { name: "big", description: "Big text", inputSchema: { type: "object", properties: { count: { type: "number" } } } },
  { name: "pid", description: "Own pid", inputSchema: { type: "object", properties: {} } },
  { name: "slow", description: "Reply after a delay", inputSchema: { type: "object", properties: { ms: { type: "number" }, text: { type: "string" } } } },
  { name: "many", description: "Many medium text blocks", inputSchema: { type: "object", properties: {} } },
  { name: "image", description: "One large image block", inputSchema: { type: "object", properties: {} } },
  { name: "edge", description: "Emoji straddling the budget cut", inputSchema: { type: "object", properties: {} } },
];
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;
  if (method === "initialize") {
    if (hang) return; // never answer: the handshake hangs until the host gives up and stops us
    send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1.0.0" } } });
  } else if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
  } else if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools } });
  } else if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    const reply = (result) => send({ jsonrpc: "2.0", id, result });
    if (name === "slow") {
      setTimeout(() => reply({ content: [{ type: "text", text: "slow:" + (args.text ?? "") }] }), args.ms ?? 500);
    } else if (name === "many") {
      reply({ content: Array.from({ length: 20 }, () => ({ type: "text", text: "m".repeat(20000) })) });
    } else if (name === "image") {
      reply({ content: [{ type: "image", data: "A".repeat(300000), mimeType: "image/png" }] });
    } else if (name === "edge") {
      reply({ content: [{ type: "text", text: "a".repeat(31999) + "\\u{1F600}" + "b".repeat(100) }] });
    } else {
      const text = name === "big" ? "b".repeat(args.count ?? 100000) : name === "pid" ? String(process.pid) : String(args.text ?? "");
      reply({ content: [{ type: "text", text }] });
    }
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
    result?: { content?: Array<{ type: string; text?: string; data?: string }>; tools?: unknown[] };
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

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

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
    cache = new McpToolCache(home, "runner-test");
    host = new LazyMcpHost({ cache, home, clientVersion: "test" });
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
    expect(list.body?.result?.tools).toHaveLength(7);
    expect(cache.read(spec)).toHaveLength(7);
  });

  it("tracks pid and start time from spawn, so stopping owns exactly that process", async () => {
    const seen: Array<{ pid: number; startedAt: number }> = [];
    const spied = new LazyMcpHost({
      cache,
      home,
      clientVersion: "test",
      stopTree: (pid, life) => {
        seen.push({ pid, startedAt: life.startedAt });
        return killTreeAndOrphans(pid, life, { graceMs: 1_000 });
      },
    });
    try {
      const token = spied.register("s-owner", spec);
      const before = Date.now();
      await rpc(spied, "s-owner", "fixture", token, "tools/call", { name: "pid" });
      const after = Date.now();
      const pid = spied.pidOf("s-owner", "fixture");
      await spied.release("s-owner");
      expect(seen).toHaveLength(1);
      expect(seen[0]?.pid).toBe(pid);
      // The recorded start is the spawn moment: inside this test's spawn window, never 0/stale.
      expect(seen[0]?.startedAt).toBeGreaterThanOrEqual(before - 1_000);
      expect(seen[0]?.startedAt).toBeLessThanOrEqual(after);
      expect(isAlive(pid ?? -1)).toBe(false);
    } finally {
      await spied.closeAll();
    }
  });

  it("kills the whole tree when the handshake hangs (no leaked process)", async () => {
    const grandchildFile = join(home, "grandchild.txt");
    const hanging = new LazyMcpHost({
      cache,
      home,
      clientVersion: "test",
      connectTimeoutMs: 600,
    });
    const hangSpec: LazyServerSpec = {
      ...spec,
      env: {
        FIXTURE_PIDFILE: pidfile,
        FIXTURE_MODE: "hang",
        FIXTURE_GRANDCHILD_FILE: grandchildFile,
      },
    };
    try {
      const token = hanging.register("s-hang", hangSpec);
      const called = await rpc(hanging, "s-hang", "fixture", token, "tools/call", { name: "pid" });
      expect(called.body?.error?.message).toBeTruthy();
      const [serverPid] = pidLines(pidfile);
      expect(serverPid).toBeDefined();
      await waitUntil(() => existsSync(grandchildFile), 30_000);
      const grandchildPid = Number(readFileSync(grandchildFile, "utf8").trim());
      expect(grandchildPid).toBeGreaterThan(0);
      await waitUntil(() => !isAlive(serverPid ?? -1) && !isAlive(grandchildPid), 30_000);
      expect(hanging.pidOf("s-hang", "fixture")).toBeNull();
    } finally {
      await hanging.closeAll();
    }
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
    // The host's manifest vouches for the file (name + SHA-256), beside it.
    const manifest = readFileSync(join(artifacts, "mcp-output", "manifest.jsonl"), "utf8");
    const entry = JSON.parse(manifest.trim().split(/\r?\n/).at(-1) ?? "{}") as {
      file: string;
      sha256: string;
    };
    expect(entry.file).toBe(basename(path));
    expect(entry.sha256).toBe(createHash("sha256").update("b".repeat(100_000)).digest("hex"));

    const small = await rpc(host, "s3", "fixture", token, "tools/call", {
      name: "echo",
      arguments: { text: "hello" },
    });
    expect(callText(small)).toBe("hello");
  });

  it("puts full outputs under the runner home artifacts when the session has none", async () => {
    const bare: LazyServerSpec = { ...spec, artifactsDir: undefined };
    const token = host.register("s-home", bare);
    const called = await rpc(host, "s-home", "fixture", token, "tools/call", {
      name: "big",
      arguments: { count: 40_000 },
    });
    const path = mcpTruncatedOutputPath(callText(called)) ?? "";
    expect(path.startsWith(join(home, "artifacts", "s-home", "mcp-output"))).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("b".repeat(40_000));
  });

  it("never splits a surrogate pair at the budget cut", async () => {
    const token = host.register("s-edge", spec);
    const called = await rpc(host, "s-edge", "fixture", token, "tools/call", { name: "edge" });
    const text = callText(called);
    expect(hasLoneSurrogate(text)).toBe(false);
    // The emoji straddling the cut is left out whole, not halved.
    expect(text).not.toContain("\u{1F600}");
  });

  it("caps the whole result too: many under-budget blocks and one huge image", async () => {
    const token = host.register("s-total", spec);
    const many = await rpc(host, "s-total", "fixture", token, "tools/call", { name: "many" });
    const manyText = callText(many);
    expect(many.body?.result?.content).toHaveLength(1);
    expect(manyText).toContain(`to ${MCP_TOOL_OUTPUT_TOTAL_CHARS} of`);
    expect(manyText.length).toBeLessThan(1_000);
    const manyPath = mcpTruncatedOutputPath(manyText) ?? "";
    expect(readFileSync(manyPath, "utf8").split("m".repeat(20_000))).toHaveLength(21);

    const image = await rpc(host, "s-total", "fixture", token, "tools/call", { name: "image" });
    const imageBlocks = image.body?.result?.content ?? [];
    expect(imageBlocks).toHaveLength(1);
    expect(imageBlocks[0]?.type).toBe("text");
    expect(JSON.stringify(image.body).length).toBeLessThan(MCP_TOOL_OUTPUT_TOTAL_CHARS);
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

  it("never idle-stops mid-call, including concurrent calls", async () => {
    const busyHost = new LazyMcpHost({
      cache,
      home,
      clientVersion: "test",
      idleTimeoutMs: 120,
    });
    try {
      const token = busyHost.register("s-busy", spec);
      // One slow call far past the idle spell completes on the same process.
      const slow = await rpc(busyHost, "s-busy", "fixture", token, "tools/call", {
        name: "slow",
        arguments: { ms: 700, text: "one" },
      });
      expect(callText(slow)).toBe("slow:one");
      const pid = busyHost.pidOf("s-busy", "fixture");
      expect(pid).not.toBeNull();
      // Two concurrent slow calls share the server; neither is cut by the idle timer.
      const [a, b] = await Promise.all([
        rpc(busyHost, "s-busy", "fixture", token, "tools/call", {
          name: "slow",
          arguments: { ms: 700, text: "a" },
        }),
        rpc(busyHost, "s-busy", "fixture", token, "tools/call", {
          name: "slow",
          arguments: { ms: 700, text: "b" },
        }),
      ]);
      expect(callText(a)).toBe("slow:a");
      expect(callText(b)).toBe("slow:b");
      expect(busyHost.pidOf("s-busy", "fixture")).toBe(pid);
      expect(pidLines(pidfile)).toEqual([pid ?? -1]);
    } finally {
      await busyHost.closeAll();
    }
  });

  it("idle-closes a started server and starts a fresh one on the next call", async () => {
    const idleHost = new LazyMcpHost({
      cache,
      home,
      clientVersion: "test",
      idleTimeoutMs: 300,
    });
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
    expect(cache.read(spec)).toHaveLength(7);

    // The explicitly loaded listing serves tools/list with no new process.
    const token = host.register("s6", spec);
    const list = await rpc(host, "s6", "fixture", token, "tools/list");
    expect(list.body?.result?.tools).toHaveLength(7);
    expect(host.pidOf("s6", "fixture")).toBeNull();
    expect(pidLines(pidfile)).toEqual([testPid]);
  });

  it("refuses a wrong token and an unknown session", async () => {
    host.register("s7", spec);
    expect((await rpc(host, "s7", "fixture", "wrong-token", "ping")).status).toBe(401);
    expect((await rpc(host, "nobody", "fixture", "whatever", "ping")).status).toBe(404);
    expect(pidLines(pidfile)).toEqual([]);
  });

  it("cache keys scope by runner and config, survive restart, and re-warm overwrites", () => {
    const specV1 = { command: "srv", args: [], env: { A: "1" }, cwd: work };
    const mine = new McpToolCache(home, "runner-a");
    mine.save(specV1, [{ name: "v1" }]);
    // A new instance over the same home+scope (a restart) still hits.
    expect(new McpToolCache(home, "runner-a").read(specV1)).toEqual([{ name: "v1" }]);
    // Another runner's scope never serves this listing, even on the same home.
    expect(new McpToolCache(home, "runner-b").read(specV1)).toBeUndefined();
    // A config change (env value) is a different key: a miss, not a stale hit.
    expect(mine.read({ ...specV1, env: { A: "2" } })).toBeUndefined();
    expect(mine.read({ ...specV1, command: "srv2" })).toBeUndefined();
    // A Test re-warm overwrites the same key.
    mine.save(specV1, [{ name: "v2" }]);
    expect(mine.read(specV1)).toEqual([{ name: "v2" }]);
  });
});

/** A provider stub that honestly declares lazy hosting (no native MCP config of its own). */
function lazyStubAdapter(
  captured: { options?: SessionOptions },
  closeThrows = false,
): ProviderAdapter {
  const capabilities: ProviderAdapter["capabilities"] = () => ({
    resume: true,
    steer: false,
    interrupt: true,
    approvals: false,
    userQuestions: false,
    subagents: false,
    rollback: false,
    fork: false,
    images: false,
    planMode: false,
    reasoningEffort: false,
    mcp: true,
    skills: false,
    mcpLazyStart: true,
    mcpOutputBudget: true,
  });
  return {
    id: "stub",
    displayName: "Stub",
    detect: async () => ({
      providerId: "stub",
      installed: true,
      version: "1.0.0",
      executablePath: null,
      loggedIn: true,
      authMethod: "none",
      account: null,
      loginExpiresAt: null,
      supported: true,
      issues: [],
      checkedAt: new Date().toISOString(),
    }),
    capabilities,
    models: () => [],
    openSession: async (opts) => {
      captured.options = opts;
      let finish: (() => void) | undefined;
      const events = (async function* () {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      })();
      const session: ProviderSession = {
        events,
        send: async () => undefined,
        interrupt: async () => undefined,
        respond: async () => undefined,
        resumeToken: () => undefined,
        close: async () => {
          finish?.();
          if (closeThrows) throw new Error("close blew up");
        },
      };
      return session;
    },
  };
}

describe("lazy MCP through the session host (#92)", () => {
  let home: string;
  let work: string;
  let script: string;
  let pidfile: string;

  beforeEach(() => {
    home = tempDir("codeden-lazy-host-");
    work = tempDir("codeden-lazy-hostwork-");
    script = join(home, "fixture.mjs");
    write(home, "fixture.mjs", FIXTURE);
    pidfile = join(home, "pids.txt");
  });

  afterEach(() => {
    removeDir(home);
    removeDir(work);
  });

  async function startStubSession(host: SessionHost, sessionId: string): Promise<void> {
    const cmd: RunnerCommandOf<"session.start"> = {
      name: "session.start",
      sessionId,
      providerId: "stub",
      options: {
        sessionId,
        role: "agent",
        cwd: work,
        autonomy: "auto",
        mcpServers: [
          {
            transport: "stdio",
            name: "fixture",
            command: process.execPath,
            args: [script],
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
    };
    await host.start(cmd);
  }

  function lazyHostFor(): LazyMcpHost {
    return new LazyMcpHost({
      cache: new McpToolCache(home, "runner-test"),
      home,
      clientVersion: "test",
    });
  }

  it("converts stdio entries to lazy HTTP endpoints and releases the started server on stop", async () => {
    const lazy = lazyHostFor();
    const captured: { options?: SessionOptions } = {};
    const registry = new ProviderRegistry([lazyStubAdapter(captured)]);
    const host = new SessionHost(registry, () => undefined, {
      lazyMcp: {
        load: async () => lazy,
        peek: () => lazy,
        baseUrl: () => "http://127.0.0.1:9/mcp/lazy",
      },
    });
    try {
      await startStubSession(host, "conv1");
      const servers = captured.options?.mcpServers ?? [];
      const fixture = servers.find((s) => s.name === "fixture");
      const codeden = servers.find((s) => s.name === "codeden");
      // The stdio entry became a lazy HTTP endpoint; the HTTP entry passed through untouched.
      expect(fixture).toMatchObject({ transport: "http" });
      if (fixture?.transport === "http") {
        expect(fixture.url).toBe("http://127.0.0.1:9/mcp/lazy/conv1/fixture");
      }
      expect(codeden).toMatchObject({ transport: "http", url: "http://127.0.0.1:1/mcp" });
      // Nothing spawned at start; first call spawns exactly one.
      expect(pidLines(pidfile)).toEqual([]);
      const token = fixture?.transport === "http" ? (fixture.headers?.Authorization ?? "") : "";
      const called = await rpc(
        lazy,
        "conv1",
        "fixture",
        token.replace(/^Bearer\s+/i, ""),
        "tools/call",
        { name: "pid" },
      );
      expect(callText(called)).not.toBe("");
      const pid = lazy.pidOf("conv1", "fixture");
      expect(isAlive(pid ?? -1)).toBe(true);
      await host.stop("conv1");
      expect(lazy.pidOf("conv1", "fixture")).toBeNull();
      await waitUntil(() => !isAlive(pid ?? -1), 30_000);
    } finally {
      await lazy.closeAll();
    }
  });

  it("releases lazy servers even when session close() throws", async () => {
    const lazy = lazyHostFor();
    const captured: { options?: SessionOptions } = {};
    const registry = new ProviderRegistry([lazyStubAdapter(captured, true)]);
    const host = new SessionHost(registry, () => undefined, {
      lazyMcp: {
        load: async () => lazy,
        peek: () => lazy,
        baseUrl: () => "http://127.0.0.1:9/mcp/lazy",
      },
    });
    try {
      await startStubSession(host, "conv2");
      const fixture = (captured.options?.mcpServers ?? []).find((s) => s.name === "fixture");
      const token =
        fixture?.transport === "http"
          ? (fixture.headers?.Authorization ?? "").replace(/^Bearer\s+/i, "")
          : "";
      await rpc(lazy, "conv2", "fixture", token, "tools/call", { name: "pid" });
      const pid = lazy.pidOf("conv2", "fixture");
      expect(isAlive(pid ?? -1)).toBe(true);
      // A provider that fails to close no longer fails the stop: its agent is ended anyway.
      await host.stop("conv2");
      // Despite the close failure, the lazy server was released and stopped: no orphan.
      expect(lazy.pidOf("conv2", "fixture")).toBeNull();
      await waitUntil(() => !isAlive(pid ?? -1), 30_000);
    } finally {
      await lazy.closeAll();
    }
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
    runner = await startRunner({ home, adapters: [lazyStubAdapter({})] });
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
    providerId: "stub",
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
