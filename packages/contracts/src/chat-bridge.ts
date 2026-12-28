import { z } from "zod";
import { Timestamp } from "./common";
import { INBOX_ACT_NOTIFY, type InboxItem, inboxWaitsOnYou } from "./entities/inbox";

/**
 * Chat bridge (#272): CodeDen posts the inbox items that wait on a person to a chat
 * service the owner already uses (Discord, Slack or Telegram), so notices reach a phone.
 * The owner creates the webhook or bot in their own workspace; CodeDen creates no account
 * and ships no bot.
 *
 * The secret (the incoming webhook URL, or a Telegram bot token) is kept in the OS
 * keychain under {@link chatBridgeSecretKey}, never in the config file, an event, a log or
 * an API response. Approvals are still decided through the scoped-token rail
 * (`remote/mcp`, #176) or in CodeDen: a notice is only a notice and grants nothing.
 */

/** A chat service the bridge can post to. */
export const ChatBridgeProvider = z.enum(["discord", "slack", "telegram"]);
export type ChatBridgeProvider = z.infer<typeof ChatBridgeProvider>;

/** Every provider, in the order the UI offers them. */
export const CHAT_BRIDGE_PROVIDERS: readonly ChatBridgeProvider[] = ChatBridgeProvider.options;

/**
 * Keychain entry of one provider's secret: `chat-bridge.<provider>` (the Discord or Slack
 * webhook URL, or the Telegram bot token). One per provider, so switching services keeps
 * each one's secret until it is cleared.
 */
export type ChatBridgeSecretKey = `chat-bridge.${ChatBridgeProvider}`;

/** The keychain entry of a provider's secret. The value itself is never put anywhere else. */
export function chatBridgeSecretKey(provider: ChatBridgeProvider): ChatBridgeSecretKey {
  return `chat-bridge.${provider}`;
}

/**
 * Whether the bridge posts a notice for `item`: anything that waits on a person, or is
 * news of a failure. The factory's own activity, automation results and plain notices are
 * left to the inbox.
 */
export function chatBridgeWantsNotice(
  item: Pick<InboxItem, "kind" | "priority" | "notify">,
): boolean {
  return INBOX_ACT_NOTIFY.includes(item.notify) || inboxWaitsOnYou(item);
}

/**
 * `GET /api/chat-bridge`: what the bridge is set to. Never the webhook URL or the bot
 * token; `configured` only says one is stored.
 */
export const ChatBridgeStatus = z.object({
  enabled: z.boolean(),
  provider: ChatBridgeProvider,
  /** The current provider's secret is stored in the keychain. */
  configured: z.boolean(),
  /** Telegram only: the chat the bot posts to (Discord and Slack use the webhook's own). */
  telegramChatId: z.string().nullable(),
  /** Notices posted so far. */
  sent: z.int().nonnegative(),
  lastSentAt: Timestamp.nullable(),
  /** Why the last delivery failed, in words (never the webhook or token), or null. */
  lastError: z.string().nullable(),
});
export type ChatBridgeStatus = z.infer<typeof ChatBridgeStatus>;

/**
 * `PUT /api/chat-bridge` (this computer only): change the switch, the provider, or the
 * provider's secret. `secret` is write-only: `null` removes it, and it is never echoed.
 */
export const SetChatBridgeRequest = z
  .object({
    enabled: z.boolean().optional(),
    provider: ChatBridgeProvider.optional(),
    /**
     * The incoming webhook URL (Discord, Slack) or bot token (Telegram) for the provider
     * after this change. Kept in the OS keychain only.
     */
    secret: z.string().trim().min(1).max(4_000).nullable().optional(),
    /** Telegram only: the chat id the bot posts to and accepts buttons from. */
    telegramChatId: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: "Say what to change.",
  });
export type SetChatBridgeRequest = z.infer<typeof SetChatBridgeRequest>;

/** `POST /api/chat-bridge/test`: posted a test message, or why it could not. */
export const ChatBridgeTestResponse = z.object({
  ok: z.boolean(),
  /** Why it failed, in words (never the webhook or token). */
  error: z.string().nullable(),
});
export type ChatBridgeTestResponse = z.infer<typeof ChatBridgeTestResponse>;

/** One Telegram approval button's stored action: which inbox item it decides. */
export const ChatBridgeTelegramAction = z.object({
  /** Inbox item to resolve. */
  itemId: z.string().min(1),
  /** The item version the notice was posted for (stale buttons are ignored). */
  version: z.string().min(1),
  /** Chat the message was sent to (callbacks from other chats are ignored). */
  chatId: z.string().min(1),
});
export type ChatBridgeTelegramAction = z.infer<typeof ChatBridgeTelegramAction>;

/**
 * `<home>/chat-bridge.json` (mode 0600): the bridge's switch, provider, Telegram chat and
 * what it has posted. It holds no secret; the webhook or token lives in the keychain.
 */
export const ChatBridgeFile = z.object({
  schemaVersion: z.literal(1).default(1),
  enabled: z.boolean().default(false),
  provider: ChatBridgeProvider.default("discord"),
  telegramChatId: z.string().nullable().default(null),
  sent: z.int().nonnegative().default(0),
  lastSentAt: Timestamp.nullable().default(null),
  lastError: z.string().nullable().default(null),
  /** The inbox item versions already posted: `<item id>:<updatedAt>` -> when they were sent. */
  delivered: z.record(z.string(), Timestamp).default({}),
  /**
   * Telegram long-poll offset (update_id + 1). Only used when the provider is Telegram;
   * kept so a restart does not reprocess old button presses.
   */
  telegramUpdateOffset: z.int().nonnegative().default(0),
  /** Pending Telegram approval buttons: short action id -> the item it decides. */
  telegramActions: z.record(z.string(), ChatBridgeTelegramAction).default({}),
});
export type ChatBridgeFile = z.infer<typeof ChatBridgeFile>;
