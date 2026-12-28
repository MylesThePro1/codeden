import { describe, expect, it } from "vitest";
import {
  CHAT_BRIDGE_PROVIDERS,
  ChatBridgeFile,
  ChatBridgeStatus,
  ChatBridgeTestResponse,
  chatBridgeSecretKey,
  chatBridgeWantsNotice,
  SetChatBridgeRequest,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: T) =>
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

const status: ChatBridgeStatus = {
  enabled: true,
  provider: "telegram",
  configured: true,
  telegramChatId: "123456",
  sent: 3,
  lastSentAt: "2026-12-21T10:00:00.000Z",
  lastError: null,
};

describe("chat bridge contracts (#272)", () => {
  it("round-trips the status, the request, the test answer and the file", () => {
    roundTrip(ChatBridgeStatus, status);
    roundTrip(SetChatBridgeRequest, { enabled: true });
    roundTrip(SetChatBridgeRequest, { provider: "slack", secret: "https://hooks.slack.com/x" });
    roundTrip(SetChatBridgeRequest, { secret: null, telegramChatId: null });
    roundTrip(ChatBridgeTestResponse, { ok: false, error: "Slack refused the message (404)." });
    roundTrip(ChatBridgeFile, {
      schemaVersion: 1,
      enabled: true,
      provider: "discord",
      telegramChatId: null,
      sent: 1,
      lastSentAt: "2026-12-21T10:00:00.000Z",
      lastError: null,
      delivered: { "inbox:1:2026-12-21T09:59:00.000Z": "2026-12-21T10:00:00.000Z" },
      telegramUpdateOffset: 42,
      telegramActions: {
        abc123: { itemId: "inbox:1", version: "inbox:1:2026-12-21T09:59:00.000Z", chatId: "99" },
      },
    });
  });

  it("starts off, with nothing delivered", () => {
    expect(ChatBridgeFile.parse({})).toEqual({
      schemaVersion: 1,
      enabled: false,
      provider: "discord",
      telegramChatId: null,
      sent: 0,
      lastSentAt: null,
      lastError: null,
      delivered: {},
      telegramUpdateOffset: 0,
      telegramActions: {},
    });
  });

  it("names one keychain entry per provider, and no secret in the file", () => {
    expect(CHAT_BRIDGE_PROVIDERS.map(chatBridgeSecretKey)).toEqual([
      "chat-bridge.discord",
      "chat-bridge.slack",
      "chat-bridge.telegram",
    ]);
    expect(Object.keys(ChatBridgeFile.parse({}))).not.toContain("secret");
    expect(ChatBridgeStatus.parse(status)).not.toHaveProperty("secret");
  });

  it("posts what waits on a person or reports a failure, and nothing the factory handles", () => {
    const item = { kind: "approval" as const, priority: "normal" as const };
    expect(chatBridgeWantsNotice({ ...item, notify: "needs_you" })).toBe(true);
    expect(chatBridgeWantsNotice({ ...item, notify: "failure" })).toBe(true);
    // An approval waits on a person whatever category it was filed under.
    expect(chatBridgeWantsNotice({ ...item, notify: "factory" })).toBe(true);
    expect(chatBridgeWantsNotice({ kind: "message", priority: "normal", notify: "factory" })).toBe(
      false,
    );
    expect(
      chatBridgeWantsNotice({ kind: "message", priority: "normal", notify: "automation" }),
    ).toBe(false);
    // A high-priority item in a category that acts goes out too.
    expect(chatBridgeWantsNotice({ kind: "message", priority: "high", notify: "needs_you" })).toBe(
      true,
    );
  });

  it("accepts only a real change", () => {
    expect(SetChatBridgeRequest.safeParse({}).success).toBe(false);
    expect(SetChatBridgeRequest.safeParse({ secret: "  " }).success).toBe(false);
    expect(SetChatBridgeRequest.safeParse({ provider: "teams" }).success).toBe(false);
    expect(SetChatBridgeRequest.parse({ secret: "  https://example.com/hook  " })).toEqual({
      secret: "https://example.com/hook",
    });
  });
});
