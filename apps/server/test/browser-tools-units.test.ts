import type { McpTokenClaims } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpHandler, RunningCalls } from "../src/mcp/endpoint";
import type { ToolRegistry } from "../src/mcp/registry";
import type { McpTokenStore } from "../src/mcp/tokens";
import { BATCH_DEADLINE_MS, browserBatch } from "../src/mcp/tools/browser-batch";
import { BrowserService } from "../src/services/browser/browser-service";
import type { RunnerPort } from "../src/services/runner-port";
import type { SessionRepo } from "../src/services/sessions/repo";

/** Session browser logic on the server, without a runner: cancelling, deadlines, addresses. */

afterEach(() => {
  vi.useRealTimers();
});

describe("cancelling a tool call", () => {
  /** An endpoint whose one tool runs until its signal aborts, for the tokens `a` and `b`. */
  function endpoint() {
    const calls: { sessionId: string | null; signal: AbortSignal }[] = [];
    const registry = {
      call: (_name: string, _args: unknown, caller: { sessionId: string; signal: AbortSignal }) =>
        new Promise((resolve) => {
          calls.push(caller);
          caller.signal.addEventListener("abort", () => resolve({ text: "stopped" }));
        }),
    } as unknown as ToolRegistry;
    const tokens = {
      verify: (token?: string) =>
        token === "a" || token === "b"
          ? ({ role: "agent", sessionId: `session-${token}`, projectId: null } as McpTokenClaims)
          : undefined,
    } as unknown as McpTokenStore;
    const handle = createMcpHandler({ tokens, registry });
    const post = (token: string, message: object) =>
      handle(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", ...message }),
        }),
      );
    const call = (token: string, id: number | string) =>
      post(token, { id, method: "tools/call", params: { name: "browser_batch", arguments: {} } });
    const cancel = (token: string, requestId: number | string) =>
      post(token, { method: "notifications/cancelled", params: { requestId } });
    const signalOf = (token: string) =>
      calls.filter((c) => c.sessionId === `session-${token}`).map((c) => c.signal.aborted);
    return { calls, call, cancel, signalOf };
  }

  it("stops the call of that token and id, and no other session's call with the same id", async () => {
    const { calls, call, cancel, signalOf } = endpoint();
    const responses = [await call("a", 7), await call("b", 7), await call("a", 8)];
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    // An unknown id, the id as another type, and an invalid token reach nothing.
    await cancel("a", 99);
    await cancel("a", "7");
    expect((await cancel("stranger", 7)).status).toBe(401);
    expect(signalOf("a")).toEqual([false, false]);

    expect((await cancel("a", 7)).status).toBe(202);
    await vi.waitFor(() => expect(signalOf("a")).toEqual([true, false]));
    expect(signalOf("b")).toEqual([false]);
    expect(await responses[0]?.text()).toContain("stopped");
    await cancel("a", 8);
    await cancel("b", 7);
    await Promise.all(responses.slice(1).map((r) => r.text()));
  });

  it("cancels neither of two calls it can't tell apart, and forgets calls however they end", async () => {
    const running = new RunningCalls();
    const never = new AbortController().signal;
    const ends: (() => void)[] = [];
    const signals: AbortSignal[] = [];
    const start = () =>
      running.run("a", 1, never, (signal) => {
        signals.push(signal);
        return new Promise<void>((resolve) => ends.push(resolve));
      });
    const both = [start(), start()];
    running.cancel("a", 1);
    expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    ends[0]?.();
    await both[0];
    running.cancel("a", 1);
    expect(signals.map((s) => s.aborted)).toEqual([false, true]);
    ends[1]?.();
    await both[1];
    await expect(
      running.run("a", 2, never, () => Promise.reject(new Error("failed"))),
    ).rejects.toThrow("failed");
    expect(running.size).toBe(0);
  });
});

describe("browser_batch", () => {
  const steps = [
    { do: "press", key: "Tab" },
    { do: "wait", text: "Ready", timeoutMs: 60_000 },
    { do: "press", key: "Enter" },
  ];
  /** A browser whose key presses work at once and whose waits never end. */
  function batch(signal: AbortSignal) {
    const sent: string[] = [];
    const agentCommand = (command: { name: string }) => {
      sent.push(command.name);
      return command.name === "browser.wait" ? new Promise(() => {}) : Promise.resolve({});
    };
    const input = browserBatch.input.parse({ steps });
    const ctx = { services: { browser: { agentCommand } }, sessionId: "s1", signal };
    const result = browserBatch.handler(input, ctx as never).then(
      () => "finished",
      (error: Error) => error.message,
    );
    return { sent, result };
  }

  it("stops at its deadline and says which steps ran", async () => {
    vi.useFakeTimers();
    const { sent, result } = batch(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(BATCH_DEADLINE_MS);
    const text = await result;
    expect(text).toMatch(/^1\. Pressed Tab\.\n2\. FAILED \(wait\): the batch ran out of its 4 min/);
    expect(text).toMatch(/Not run: step 3\.$/);
    expect(sent).toEqual(["browser.press", "browser.wait"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops when its call is cancelled, and runs nothing after", async () => {
    const call = new AbortController();
    const { sent, result } = batch(call.signal);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    call.abort();
    expect(await result).toMatch(/2\. FAILED \(wait\): the call was cancelled/);
    expect(sent).toEqual(["browser.press", "browser.wait"]);
  });
});

describe("addresses the session browser may open", () => {
  it("refuses files on disk before they reach the runner, which may be older", async () => {
    const sent: { name: string; url?: string }[] = [];
    const runner = {
      request: async (command: { name: string; url?: string }) => {
        sent.push(command);
        return { tabs: [{ tabId: "t1", url: "about:blank", title: "", active: true }] };
      },
    } as unknown as RunnerPort;
    const repo = { get: () => ({ id: "s1" }) } as unknown as SessionRepo;
    const browser = new BrowserService({ runner, repo });
    for (const url of ["file:///etc/passwd", "C:\\Users\\me\\.env", "chrome://settings"]) {
      const refused = { code: "invalid_url" };
      await expect(browser.open("s1", url)).rejects.toMatchObject(refused);
      await expect(browser.navigate("s1", url)).rejects.toMatchObject(refused);
      await expect(browser.agentNavigate("s1", url)).rejects.toMatchObject(refused);
      await expect(
        browser.agentCommand({ name: "browser.tabs.open", sessionId: "s1", url }),
      ).rejects.toMatchObject(refused);
    }
    // Not even a browser to refuse it in.
    expect(sent).toEqual([]);
    await browser.navigate("s1", "localhost:5173");
    expect(sent.at(-1)).toMatchObject({ name: "browser.navigate", url: "localhost:5173" });
  });
});
