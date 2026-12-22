import {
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

/** The slice of the inbox the bridge reads: its open items. */
export interface ChatBridgeInbox {
  list(query?: { status?: "open" }): InboxItem[];
}

/** The slice of the projects the bridge reads: names for notices. */
export interface ChatBridgeProjects {
  list(): Array<{ id: string; name: string }>;
}

export interface ChatBridgeOptions {
  /** `<home>/chat-bridge.json`. */
  file: string;
  secrets: SecretStore;
  inbox: ChatBridgeInbox;
  projects: ChatBridgeProjects;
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
        const result = await this.send(
          secret,
          chatNoticeText(item, item.projectId ? projects.get(item.projectId) : undefined),
        );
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
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The secret of one provider from the keychain, or null. */
  private secret(provider: ChatBridgeProvider): Promise<string | null> {
    return this.opts.secrets.get(chatBridgeSecretKey(provider));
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

  private save(): void {
    writeJsonFile(this.opts.file, this.data, FILE_MODE);
  }
}

/** The version of an inbox item a notice was posted for: a repeat failure posts again. */
function versionKey(item: InboxItem): string {
  return `${item.id}:${item.updatedAt}`;
}
