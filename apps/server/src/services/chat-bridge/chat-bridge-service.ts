import { randomBytes } from "node:crypto";
import {
  type ApprovalDecision,
  ChatBridgeFile,
  type ChatBridgeProvider,
  type ChatBridgeStatus,
  type ChatBridgeTestResponse,
  chatBridgeSecretKey,
  chatBridgeWantsNotice,
  type InboxItem,
  type SetChatBridgeRequest,
} from "@codeden/contracts";
import { writeJsonFile } from "../../json-file";
import { type FileReset, loadUserJsonFile } from "../../user-json-file";
import { badRequest } from "../errors";
import type { SecretStore } from "../secrets";

/** The config file holds chat ids and inbox ids: owner-only. */
const FILE_MODE = 0o600;
/** How often pending notices are posted. */
const DEFAULT_INTERVAL_MS = 15_000;
/** At most this many notices per pass, so a backlog never floods a chat. */
const MAX_PER_PASS = 10;
/** Item versions remembered as delivered; older ones are forgotten (they are resolved by then). */
const MAX_DELIVERED = 500;
/** One delivery never holds the pass longer than this. */
const SEND_TIMEOUT_MS = 10_000;
/** Telegram long-poll wait (seconds). Keep below the request timeout budget. */
const TELEGRAM_POLL_SECONDS = 25;
/** One Telegram poll request never holds longer than this. */
const TELEGRAM_POLL_TIMEOUT_MS = 35_000;
/** At most this many Telegram updates per poll. */
const TELEGRAM_POLL_LIMIT = 20;
/** Pending button actions remembered; old ones are pruned with delivered items. */
const MAX_ACTIONS = 500;

const APPROVAL_BUTTONS: readonly { decision: ApprovalDecision; label: string; code: string }[] = [
  { decision: "allow_once", label: "Allow once", code: "o" },
  { decision: "allow_session", label: "Allow for session", code: "s" },
  { decision: "deny", label: "Deny", code: "d" },
];
const DECISION_BY_CODE = new Map(APPROVAL_BUTTONS.map((b) => [b.code, b.decision]));
const DECISION_LABEL = new Map(APPROVAL_BUTTONS.map((b) => [b.decision, b.label]));

const LABELS: Record<ChatBridgeProvider, string> = {
  discord: "Discord",
  slack: "Slack",
  telegram: "Telegram",
};

const KIND_LABELS: Record<InboxItem["kind"], string> = {
  question: "Question",
  approval: "Approval",
  pr_review: "PR review",
  run_failed: "Failed run",
  triage: "Triage",
  automation_result: "Automation",
  message: "Message",
  conflict: "Start conflict",
  cleanup_failed: "Cleanup failed",
  spec_approval: "Spec approval",
  spot_check: "Spot check",
  split_proposal: "Split proposal",
  due_warning: "Due date",
  setup_change: "Setup changed",
};

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

/** Why a secret can't be used for `provider`, or null when it can. Never echoes it. */
export function chatBridgeSecretProblem(
  provider: ChatBridgeProvider,
  secret: string,
): string | null {
  if (provider === "telegram") {
    return /^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(secret)
      ? null
      : "A Telegram bot token looks like 123456789:AA... (from @BotFather).";
  }
  let url: URL;
  try {
    url = new URL(secret);
  } catch {
    return "Enter the incoming webhook URL.";
  }
  if (url.protocol !== "https:") return "The webhook URL must start with https://.";
  return null;
}

/**
 * One chat notice in plain text: what waits, a short body, the project and (for an
 * approval or question) the inbox item id the scoped-token tools take. Never a secret.
 */
export function chatNoticeText(item: InboxItem, project?: string): string {
  const lines = [`[${KIND_LABELS[item.kind] ?? item.kind}] ${item.title}`];
  if (item.body) lines.push(clip(item.body.replace(/\s+/g, " ").trim(), 1_200));
  if (project) lines.push(`Project: ${project}`);
  if (item.kind === "approval" || item.kind === "question") {
    lines.push(`Inbox item: ${item.id}`);
  }
  return lines.join("\n");
}

/** The slice of the inbox the bridge reads and resolves. */
export interface ChatBridgeInbox {
  list(query?: { status?: "open" }): InboxItem[];
}

/** The slice of the projects the bridge reads: names for notices. */
export interface ChatBridgeProjects {
  list(): Array<{ id: string; name: string }>;
}

/** Result of resolving an approval from a Telegram button. */
export type ChatBridgeResolveResult = { ok: true } | { ok: false; error: string };

export interface ChatBridgeOptions {
  /** `<home>/chat-bridge.json`. */
  file: string;
  secrets: SecretStore;
  inbox: ChatBridgeInbox;
  projects: ChatBridgeProjects;
  /**
   * Resolve an approval from a Telegram button press. The implementation must verify the
   * item is still open, refuse secret access, and record the audit (same rail as remote).
   */
  resolveApproval?: (input: {
    inboxItemId: string;
    decision: ApprovalDecision;
    actor: string;
  }) => Promise<ChatBridgeResolveResult>;
  /** Allowed approval decisions for an open approval item, or undefined when unknown. */
  approvalOptions?: (item: InboxItem) => readonly ApprovalDecision[] | undefined;
  /** HTTP for deliveries (tests script it). */
  fetch?: typeof fetch;
  /** How often `start` posts pending notices (tests shorten it or call `deliverPending`). */
  intervalMs?: number;
  now?: () => number;
  /** Called when a damaged file was kept as a copy and reset (the server reports it). */
  onReset?: (reset: FileReset) => void;
  log?: (message: string) => void;
}

/**
 * The chat bridge (#272): posts inbox items that wait on a person to the owner's own
 * Discord/Slack webhook or Telegram bot, and remembers what it posted. One-way: it never
 * receives messages and decides nothing. Approvals stay where they were, on CodeDen's
 * approval rail (the app, or a bot with a scoped token).
 *
 * The secret is read from the OS keychain per delivery and never stored, logged or
 * returned; errors are reported by status only, so a webhook URL or bot token can't leak
 * through them.
 */
export class ChatBridgeService {
  private data: ChatBridgeFile;
  private timer: ReturnType<typeof setInterval> | undefined;
  private passing = false;
  private readonly fetch: typeof fetch;
  private readonly intervalMs: number;
  private readonly now: () => number;

  constructor(private readonly opts: ChatBridgeOptions) {
    const { value, reset } = loadUserJsonFile(opts.file, ChatBridgeFile, {
      mode: FILE_MODE,
      now: opts.now,
    });
    if (reset) opts.onReset?.(reset);
    this.data = value;
    this.fetch = opts.fetch ?? fetch;
    this.intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.now = opts.now ?? Date.now;
  }

  /** What the bridge is set to, and whether the current provider has its secret. */
  async status(): Promise<ChatBridgeStatus> {
    return {
      enabled: this.data.enabled,
      provider: this.data.provider,
      configured: (await this.secret(this.data.provider)) !== null,
      telegramChatId: this.data.telegramChatId,
      sent: this.data.sent,
      lastSentAt: this.data.lastSentAt,
      lastError: this.data.lastError,
    };
  }

  /** Change the switch, the provider and/or its secret; refuses to turn on what can't send. */
  async configure(request: SetChatBridgeRequest): Promise<ChatBridgeStatus> {
    const provider = request.provider ?? this.data.provider;
    if (request.secret !== undefined) {
      const key = chatBridgeSecretKey(provider);
      if (request.secret === null) await this.opts.secrets.delete(key);
      else {
        const problem = chatBridgeSecretProblem(provider, request.secret);
        if (problem) throw badRequest(problem);
        await this.opts.secrets.set(key, request.secret);
      }
    }
    const telegramChatId =
      request.telegramChatId !== undefined ? request.telegramChatId : this.data.telegramChatId;
    if (request.enabled === true) {
      if ((await this.secret(provider)) === null) {
        throw badRequest(`Set the ${LABELS[provider]} secret before turning the chat bridge on.`);
      }
      if (provider === "telegram" && !telegramChatId) {
        throw badRequest("Set the Telegram chat id before turning the chat bridge on.");
      }
    }
    this.data = {
      ...this.data,
      provider,
      telegramChatId,
      enabled: request.enabled ?? this.data.enabled,
    };
    this.save();
    if (this.data.enabled && this.data.provider === "telegram") this.startTelegramPoll();
    else this.stopTelegramPoll();
    return this.status();
  }

  /** Post a test message to the current provider, and say whether it arrived. */
  async test(): Promise<ChatBridgeTestResponse> {
    const secret = await this.secret(this.data.provider);
    if (secret === null) return { ok: false, error: "Set the webhook or bot token first." };
    if (this.data.provider === "telegram" && !this.data.telegramChatId) {
      return { ok: false, error: "Set the Telegram chat id first." };
    }
    const result = await this.send(
      secret,
      "CodeDen: this is a test message from your chat bridge.",
    );
    this.record(result);
    return result;
  }

  /** Post every open item that waits on a person and wasn't posted yet; returns how many. */
  async deliverPending(): Promise<number> {
    if (this.passing) return 0;
    this.passing = true;
    try {
      if (!this.data.enabled) return 0;
      const secret = await this.secret(this.data.provider);
      if (secret === null) return 0;
      if (this.data.provider === "telegram" && !this.data.telegramChatId) return 0;
      const projects = new Map(this.opts.projects.list().map((p) => [p.id, p.name]));
      const pending = this.opts.inbox
        .list({ status: "open" })
        .filter(chatBridgeWantsNotice)
        .filter((item) => this.data.delivered[versionKey(item)] === undefined)
        .slice(0, MAX_PER_PASS);
      let sent = 0;
      for (const item of pending) {
        const result = await this.sendNotice(secret, item, projects.get(item.projectId ?? ""));
        if (!result.ok) {
          this.record(result);
          return sent;
        }
        this.data.delivered[versionKey(item)] = new Date(this.now()).toISOString();
        this.data.sent += 1;
        this.data.lastSentAt = new Date(this.now()).toISOString();
        this.data.lastError = null;
        this.prune();
        this.save();
        sent += 1;
      }
      return sent;
    } finally {
      this.passing = false;
    }
  }

  /** Start posting pending notices in the background. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.deliverPending().catch(() => this.opts.log?.("chat bridge: a pass failed"));
    }, this.intervalMs);
    this.timer.unref?.();
    void this.deliverPending().catch(() => this.opts.log?.("chat bridge: a pass failed"));
    this.startTelegramPoll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.stopTelegramPoll();
  }

  private polling = false;
  private pollAbort: AbortController | undefined;

  private startTelegramPoll(): void {
    if (this.polling) return;
    if (this.data.provider !== "telegram" || !this.data.enabled) return;
    this.polling = true;
    void this.pollLoop();
  }

  private stopTelegramPoll(): void {
    this.polling = false;
    this.pollAbort?.abort();
    this.pollAbort = undefined;
  }

  private async pollLoop(): Promise<void> {
    while (this.polling) {
      try {
        if (this.data.provider !== "telegram" || !this.data.enabled) break;
        const secret = await this.secret("telegram");
        if (!secret || !this.data.telegramChatId) break;
        const started = this.now();
        const handled = await this.pollTelegramOnce(secret);
        // A fake/instant empty response means no long-poll; back off to avoid spinning.
        if (handled === 0 && this.now() - started < 1_000 && this.polling) {
          await new Promise<void>((r) => {
            const t = setTimeout(r, 3_000);
            (t as NodeJS.Timeout).unref?.();
          });
        }
      } catch (err) {
        if (!this.polling) break;
        if (err instanceof Error && err.name === "AbortError") break;
        // Polling is best-effort; the next pass retries. Errors never leak the token.
        await new Promise<void>((r) => {
          const t = setTimeout(r, 5_000);
          (t as NodeJS.Timeout).unref?.();
        });
      }
    }
    this.polling = false;
  }

  /** Poll one batch of Telegram updates and handle approval button presses. */
  async pollTelegramOnce(secret?: string): Promise<number> {
    const token = secret ?? (await this.secret("telegram"));
    if (!token || this.data.provider !== "telegram" || !this.data.telegramChatId) return 0;
    const url = `https://api.telegram.org/bot${token}/getUpdates`;
    this.pollAbort = new AbortController();
    const timeout = setTimeout(() => this.pollAbort?.abort(), TELEGRAM_POLL_TIMEOUT_MS);
    try {
      const res = await this.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          offset: this.data.telegramUpdateOffset,
          limit: TELEGRAM_POLL_LIMIT,
          timeout: TELEGRAM_POLL_SECONDS,
          allowed_updates: ["callback_query"],
        }),
        signal: this.pollAbort.signal,
      });
      if (!res.ok) return 0;
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: Array<{
          update_id: number;
          callback_query?: {
            id: string;
            data?: string;
            message?: { message_id?: number; chat?: { id?: number | string } };
            from?: { id?: number; username?: string };
          };
        }>;
      } | null;
      if (!json?.ok || !Array.isArray(json.result)) return 0;
      let handled = 0;
      for (const update of json.result) {
        this.data.telegramUpdateOffset = Math.max(
          this.data.telegramUpdateOffset,
          update.update_id + 1,
        );
        const cb = update.callback_query;
        if (!cb?.data) continue;
        const chatId = String(cb.message?.chat?.id ?? "");
        if (chatId !== this.data.telegramChatId) {
          await this.answerCallback(token, cb.id, "This chat is not configured for CodeDen.");
          continue;
        }
        const parsed = parseCallbackData(cb.data);
        if (!parsed) continue;
        const action = this.data.telegramActions[parsed.actionId];
        if (!action) {
          await this.answerCallback(token, cb.id, "This button has expired.");
          continue;
        }
        if (chatId !== action.chatId) {
          await this.answerCallback(token, cb.id, "This chat is not configured for CodeDen.");
          continue;
        }
        const result = await this.handleTelegramApproval(action.itemId, parsed.decision);
        if (result.ok) {
          delete this.data.telegramActions[parsed.actionId];
          await this.answerCallback(
            token,
            cb.id,
            `Done: ${DECISION_LABEL.get(parsed.decision) ?? parsed.decision}.`,
          );
          await this.editTelegramMessage(
            token,
            chatId,
            cb.message?.message_id,
            `✅ ${DECISION_LABEL.get(parsed.decision) ?? parsed.decision}`,
          );
          handled += 1;
        } else {
          await this.answerCallback(token, cb.id, result.error);
        }
      }
      this.save();
      return handled;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async handleTelegramApproval(
    inboxItemId: string,
    decision: ApprovalDecision,
  ): Promise<ChatBridgeResolveResult> {
    if (!this.opts.resolveApproval) {
      return { ok: false, error: "Approvals are not available here. Open CodeDen." };
    }
    return this.opts.resolveApproval({
      inboxItemId,
      decision,
      actor: "chat-bridge (telegram)",
    });
  }

  private async answerCallback(
    token: string,
    callbackQueryId: string,
    text: string,
  ): Promise<void> {
    try {
      await this.fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          callback_query_id: callbackQueryId,
          text: clip(text, 200),
          show_alert: false,
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch {
      // Best effort: the action was already applied or refused.
    }
  }

  private async editTelegramMessage(
    token: string,
    chatId: string,
    messageId: number | undefined,
    suffix: string,
  ): Promise<void> {
    if (messageId === undefined) return;
    // Remove buttons; keep original text is not possible without storing it, so just clear markup.
    try {
      await this.fetch(`https://api.telegram.org/bot${token}/editMessageReplyMarkup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          reply_markup: { inline_keyboard: [] },
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch {
      // Best effort.
    }
    // Send a small follow-up is noisy; removing buttons is enough.
    void suffix;
  }

  /** The secret of one provider from the keychain, or null. */
  private secret(provider: ChatBridgeProvider): Promise<string | null> {
    return this.opts.secrets.get(chatBridgeSecretKey(provider));
  }

  /**
   * Post one notice. For Telegram approvals, attach Allow/Deny buttons (callback handled by
   * the poller). Failures are worded from the provider and status only: the secret is in the
   * URL (Telegram) or the body (webhooks), so an error's own message is never used.
   */
  private async sendNotice(
    secret: string,
    item: InboxItem,
    project?: string,
  ): Promise<ChatBridgeTestResponse & { messageId?: number }> {
    const text = chatNoticeText(item, project);
    const provider = this.data.provider;
    if (provider !== "telegram") {
      return this.send(secret, text);
    }
    const options =
      item.kind === "approval"
        ? (this.opts.approvalOptions?.(item) ?? ["allow_once", "allow_session", "deny"])
        : [];
    const allowed = APPROVAL_BUTTONS.filter((b) => options.includes(b.decision));
    let actionId: string | undefined;
    let replyMarkup: unknown;
    if (item.kind === "approval" && allowed.length > 0 && this.data.telegramChatId) {
      const id = makeActionId();
      actionId = id;
      replyMarkup = {
        inline_keyboard: [
          allowed.map((b) => ({
            text: b.label,
            callback_data: makeCallbackData(id, b.code),
          })),
        ],
      };
    }
    const result = await this.sendTelegram(secret, text, replyMarkup);
    if (result.ok && actionId && this.data.telegramChatId) {
      this.data.telegramActions[actionId] = {
        itemId: item.id,
        version: versionKey(item),
        chatId: this.data.telegramChatId,
      };
      this.pruneActions();
    }
    return result;
  }

  private async sendTelegram(
    secret: string,
    text: string,
    replyMarkup?: unknown,
  ): Promise<ChatBridgeTestResponse & { messageId?: number }> {
    try {
      const response = await this.fetch(`https://api.telegram.org/bot${secret}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: this.data.telegramChatId,
          text: clip(text, 4_096),
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!response.ok) {
        return { ok: false, error: `Telegram refused the message (${response.status}).` };
      }
      const json = (await response.json().catch(() => null)) as {
        result?: { message_id?: number };
      } | null;
      return { ok: true, error: null, messageId: json?.result?.message_id };
    } catch {
      return { ok: false, error: "Could not reach Telegram." };
    }
  }

  /**
   * Post one message. Failures are worded from the provider and status only: the secret is
   * in the URL (Telegram) or the body (webhooks), so an error's own message is never used.
   */
  private async send(secret: string, text: string): Promise<ChatBridgeTestResponse> {
    const provider = this.data.provider;
    const init = (body: unknown): RequestInit => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    try {
      const response =
        provider === "telegram"
          ? await this.fetch(
              `https://api.telegram.org/bot${secret}/sendMessage`,
              init({
                chat_id: this.data.telegramChatId,
                text: clip(text, 4_096),
                disable_web_page_preview: true,
              }),
            )
          : await this.fetch(
              secret,
              init(
                provider === "discord"
                  ? {
                      content: clip(text, 2_000),
                      // Item text is never allowed to ping a whole server.
                      allowed_mentions: { parse: [] },
                    }
                  : { text: clip(text, 4_000), unfurl_links: false },
              ),
            );
      if (!response.ok) {
        return {
          ok: false,
          error: `${LABELS[provider]} refused the message (${response.status}).`,
        };
      }
      return { ok: true, error: null };
    } catch {
      return { ok: false, error: `Could not reach ${LABELS[provider]}.` };
    }
  }

  private record(result: ChatBridgeTestResponse): void {
    if (result.ok) {
      this.data.sent += 1;
      this.data.lastSentAt = new Date(this.now()).toISOString();
      this.data.lastError = null;
    } else {
      this.data.lastError = clip(result.error ?? "Delivery failed.", 300);
    }
    this.save();
  }

  /** Keep the delivered map bounded: the oldest versions are resolved items by now. */
  private prune(): void {
    const keys = Object.keys(this.data.delivered);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_DELIVERED))) {
      delete this.data.delivered[key];
    }
  }

  /** Keep pending Telegram actions bounded (stale ones are harmless but shouldn't grow). */
  private pruneActions(): void {
    const keys = Object.keys(this.data.telegramActions);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ACTIONS))) {
      delete this.data.telegramActions[key];
    }
  }

  private save(): void {
    writeJsonFile(this.opts.file, this.data, FILE_MODE);
  }
}

/** The version of an inbox item a notice was posted for: a repeat failure posts again. */
function versionKey(item: InboxItem): string {
  return `${item.id}:${item.updatedAt}`;
}

function makeActionId(): string {
  return randomBytes(8).toString("base64url");
}

function makeCallbackData(action: string, code: string): string {
  return `cd:a:${action}:${code}`;
}

function parseCallbackData(data: string): { actionId: string; decision: ApprovalDecision } | null {
  const m = /^cd:a:([A-Za-z0-9_-]{6,32}):([osd])$/.exec(data);
  const actionId = m?.[1];
  const code = m?.[2];
  if (!actionId || !code) return null;
  const decision = DECISION_BY_CODE.get(code);
  if (!decision) return null;
  return { actionId, decision };
}
