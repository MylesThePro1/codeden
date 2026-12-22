import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatBridgeStatus, ChatBridgeTestResponse, type InboxItem } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { chatNoticeText } from "../src/services/chat-bridge/chat-bridge-service";
import { removeTree } from "./support/remove-tree";

const TOKEN = "c".repeat(64);
const SLACK = "https://hooks.slack.com/services/T000/B000/very-secret-webhook";
const DISCORD = "https://discord.com/api/webhooks/1/very-secret-webhook";
const TELEGRAM = "123456789:AAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

let home: string;
let server: RunningServer;
let calls: { url: string; body: unknown }[];
let reply: () => Response;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-chat-bridge-"));
  calls = [];
  reply = () => new Response("ok", { status: 200 });
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    });
    return reply();
  }) as typeof globalThis.fetch;
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: home,
    chatBridge: { fetch, intervalMs: 60_000 },
    log: () => {},
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) as unknown };
};

const status = async () => ChatBridgeStatus.parse((await call("GET", "/chat-bridge")).json());

let n = 0;
const item = (over: Partial<InboxItem> = {}): InboxItem => {
  const at = "2026-12-21T09:00:00.000Z";
  n += 1;
  return {
    id: `inbox:test:${n}`,
    kind: "approval",
    status: "open",
    priority: "normal",
    notify: "needs_you",
    title: "Allow: git push",
    body: "git push origin main",
    projectId: null,
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: at,
    updatedAt: at,
    resolvedAt: null,
    resolution: null,
    ...over,
  };
};

describe("chat bridge (#272)", () => {
  it("keeps its secret in the keychain, never in the file or a response", async () => {
    expect(await status()).toMatchObject({
      enabled: false,
      provider: "discord",
      configured: false,
      sent: 0,
      lastError: null,
    });

    // Nothing to send with, or not a usable URL: refused with a reason, not stored.
    expect((await call("PUT", "/chat-bridge", { enabled: true })).status).toBe(400);
    expect(
      (await call("PUT", "/chat-bridge", { secret: "http://insecure.example/hook" })).status,
    ).toBe(400);
    expect((await call("PUT", "/chat-bridge", { secret: "not a url" })).status).toBe(400);

    const set = await call("PUT", "/chat-bridge", { secret: SLACK });
    expect(set.status).toBe(200);
    expect(ChatBridgeStatus.parse(set.json())).toMatchObject({ configured: true, enabled: false });
    expect(set.text).not.toContain(SLACK);
    expect(readFileSync(server.paths.chatBridge, "utf8")).not.toContain(SLACK);
    expect(JSON.stringify(await status())).not.toContain(SLACK);
  });

  it("posts each waiting item once, and remembers it across a new pass", async () => {
    await call("PUT", "/chat-bridge", { provider: "slack", secret: SLACK, enabled: true });
    server.services.inbox.put(item());
    server.services.inbox.put(
      item({ kind: "message", notify: "factory", title: "Factory handled this itself" }),
    );

    expect(await server.services.chatBridge.deliverPending()).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(SLACK);
    expect(calls[0]?.body).toMatchObject({
      text: expect.stringContaining("[Approval] Allow: git push"),
    });
    expect((await status()).sent).toBe(1);

    // The same item version is not posted twice; the factory's own item never was.
    expect(await server.services.chatBridge.deliverPending()).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it("formats Discord, Slack and Telegram, and never puts the token in an error", async () => {
    await call("PUT", "/chat-bridge", { provider: "discord", secret: DISCORD, enabled: true });
    server.services.inbox.put(item({ id: "inbox:d:1", kind: "pr_review", title: "PR #7 ready" }));
    await server.services.chatBridge.deliverPending();
    expect(calls.at(-1)?.body).toMatchObject({
      content: expect.stringContaining("PR #7 ready"),
      allowed_mentions: { parse: [] },
    });

    await call("PUT", "/chat-bridge", {
      provider: "slack",
      secret: SLACK,
      telegramChatId: null,
    });
    server.services.inbox.put(item({ id: "inbox:s:1", title: "Run failed", notify: "failure" }));
    await server.services.chatBridge.deliverPending();
    expect(calls.at(-1)?.body).toMatchObject({ text: expect.stringContaining("Run failed") });

    await call("PUT", "/chat-bridge", { provider: "telegram", secret: TELEGRAM });
    // Telegram needs the chat it posts to before it can be on.
    expect((await call("PUT", "/chat-bridge", { enabled: true })).status).toBe(400);
    await call("PUT", "/chat-bridge", { telegramChatId: "42" });
    server.services.inbox.put(item({ id: "inbox:t:1", kind: "question", title: "Which one?" }));
    await server.services.chatBridge.deliverPending();
    expect(calls.at(-1)?.url).toBe(`https://api.telegram.org/bot${TELEGRAM}/sendMessage`);
    expect(calls.at(-1)?.body).toMatchObject({
      chat_id: "42",
      text: expect.stringContaining("Inbox item: inbox:t:1"),
    });

    // The provider refuses: the item stays pending, and the error names no token.
    reply = () => new Response("unauthorized", { status: 401 });
    server.services.inbox.put(item({ id: "inbox:t:2", title: "Second" }));
    await server.services.chatBridge.deliverPending();
    const failed = await status();
    expect(failed.lastError).toBe("Telegram refused the message (401).");
    expect(JSON.stringify(failed)).not.toContain(TELEGRAM);
    expect(JSON.stringify(failed)).not.toContain("AAaaaa");

    // A network failure is just as quiet.
    reply = () => {
      throw new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TELEGRAM}`);
    };
    await server.services.chatBridge.deliverPending();
    expect((await status()).lastError).toBe("Could not reach Telegram.");
  });

  it("posts a test message and reports a failure without the secret", async () => {
    await call("PUT", "/chat-bridge", { provider: "slack", secret: SLACK });
    const ok = ChatBridgeTestResponse.parse((await call("POST", "/chat-bridge/test")).json());
    expect(ok).toEqual({ ok: true, error: null });
    expect(calls).toHaveLength(1);

    reply = () => new Response("no", { status: 404 });
    const bad = ChatBridgeTestResponse.parse((await call("POST", "/chat-bridge/test")).json());
    expect(bad).toEqual({ ok: false, error: "Slack refused the message (404)." });
    expect((await status()).lastError).toBe("Slack refused the message (404).");
  });

  it("writes a notice from an item: kind, body, project and the item id for approvals", () => {
    const approval = chatNoticeText(item({ id: "inbox:a", body: "line one\nline two" }), "shop");
    expect(approval).toBe(
      "[Approval] Allow: git push\nline one line two\nProject: shop\nInbox item: inbox:a",
    );
    expect(chatNoticeText(item({ kind: "run_failed", notify: "failure", body: null }))).toBe(
      "[Failed run] Allow: git push",
    );
  });
});
