import {
  ChatBridgeStatus,
  ChatBridgeTestResponse,
  type SetChatBridgeRequest,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/** The chat bridge (#272): notices to Discord, Slack or Telegram. */
export interface ChatBridgeApi {
  status(): Promise<ChatBridgeStatus>;
  /**
   * Change the switch, the provider or its secret (write-only; `null` clears it).
   * This computer only: another signed-in device gets a 403.
   */
  set(request: SetChatBridgeRequest): Promise<ChatBridgeStatus>;
  /** Post a test message to the current provider. */
  test(): Promise<ChatBridgeTestResponse>;
}

export function httpChatBridgeApi(http: Fetcher): ChatBridgeApi {
  const parse = (v: unknown) => ChatBridgeStatus.parse(v);
  return {
    status: () => http.get("/chat-bridge", parse),
    set: (request) => http.call("PUT", "/chat-bridge", request, parse),
    test: () => http.post("/chat-bridge/test", {}, (v) => ChatBridgeTestResponse.parse(v)),
  };
}

/** In-memory chat bridge for the mock client: nothing is sent anywhere. */
export function mockChatBridgeApi(): ChatBridgeApi {
  let status: ChatBridgeStatus = {
    enabled: false,
    provider: "discord",
    configured: false,
    telegramChatId: null,
    sent: 0,
    lastSentAt: null,
    lastError: null,
  };
  const wait = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 80));
  return {
    status: () => wait(structuredClone(status)),
    set: (request) => {
      const provider = request.provider ?? status.provider;
      if (request.secret !== undefined) {
        status = { ...status, provider, configured: request.secret !== null };
      }
      if (request.provider !== undefined) status = { ...status, provider };
      if (request.telegramChatId !== undefined) {
        status = { ...status, telegramChatId: request.telegramChatId };
      }
      if (request.enabled !== undefined) status = { ...status, enabled: request.enabled };
      if (status.enabled && !status.configured) {
        return Promise.reject(new Error("Set the webhook or bot token first."));
      }
      return wait(structuredClone(status));
    },
    test: () => {
      if (!status.configured) {
        return wait({ ok: false, error: "Set the webhook or bot token first." });
      }
      status = {
        ...status,
        sent: status.sent + 1,
        lastSentAt: new Date().toISOString(),
        lastError: null,
      };
      return wait({ ok: true, error: null });
    },
  };
}
