import {
  CHAT_BRIDGE_PROVIDERS,
  type ChatBridgeProvider,
  type ChatBridgeStatus,
  type SetChatBridgeRequest,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { ago } from "@/lib/format";
import { Segmented, SettingRow, SettingsSection } from "./settings-ui";

export const CHAT_BRIDGE_KEY = ["chat-bridge"] as const;

const LABELS: Record<ChatBridgeProvider, string> = {
  discord: "Discord",
  slack: "Slack",
  telegram: "Telegram",
};

const SECRET_PLACEHOLDER: Record<ChatBridgeProvider, string> = {
  discord: "https://discord.com/api/webhooks/…",
  slack: "https://hooks.slack.com/services/…",
  telegram: "123456789:AA… (from @BotFather)",
};

/**
 * Settings › Notifications › Chat bridge (#272): post what waits on you to the owner's own
 * Discord/Slack webhook or Telegram bot. One-way; approvals are still decided in CodeDen or
 * through a scoped remote agent token. This computer only (the route is loopback-only).
 */
export function ChatBridgeSettings() {
  const client = useClient();
  const queryClient = useQueryClient();
  const { data, error } = useQuery({
    queryKey: CHAT_BRIDGE_KEY,
    queryFn: () => client.chatBridge.status(),
    refetchInterval: 15_000,
  });
  const [secret, setSecret] = useState("");
  const [chatId, setChatId] = useState("");
  const apply = (next: ChatBridgeStatus) => queryClient.setQueryData(CHAT_BRIDGE_KEY, next);
  const save = useMutation({
    mutationFn: (request: SetChatBridgeRequest) => client.chatBridge.set(request),
    onSuccess: (next) => {
      apply(next);
      setSecret("");
      toast.success("Chat bridge saved");
    },
    onError: (e) => toast.error("Chat bridge not changed", { description: e.message }),
  });
  const test = useMutation({
    mutationFn: () => client.chatBridge.test(),
    onSuccess: (result) => {
      if (result.ok) toast.success("Test message sent");
      else toast.error("Test message failed", { description: result.error ?? undefined });
      void queryClient.invalidateQueries({ queryKey: CHAT_BRIDGE_KEY });
    },
    onError: (e) => toast.error("Test message failed", { description: e.message }),
  });

  if (error) {
    return (
      <SettingsSection title="Chat bridge">
        <p className="p-4 text-[13px] text-muted-foreground">
          The chat bridge is managed on the computer running CodeDen.
        </p>
      </SettingsSection>
    );
  }
  const provider = data?.provider ?? "discord";
  const busy = save.isPending;
  return (
    <SettingsSection
      title="Chat bridge"
      description="Post what waits on you to a chat service you already use. CodeDen creates no account and ships no bot."
    >
      <SettingRow label="Service" help="Where notices are posted.">
        <Segmented
          value={provider}
          options={CHAT_BRIDGE_PROVIDERS.map((p) => ({ value: p, label: LABELS[p] }))}
          onChange={(next) => save.mutate({ provider: next })}
        />
      </SettingRow>
      <SettingRow
        label="Send notices"
        help="Each inbox item that waits on a person: approvals, questions, PRs, failed runs. Off posts nothing."
      >
        <Switch
          checked={data?.enabled ?? false}
          disabled={!data || busy}
          onCheckedChange={(enabled) => save.mutate({ enabled })}
        />
      </SettingRow>
      <SettingRow
        stacked
        label={provider === "telegram" ? "Bot token" : "Webhook URL"}
        help={
          provider === "telegram"
            ? "From @BotFather. Kept in the OS keychain, never shown again."
            : "The incoming webhook URL of your channel. Kept in the OS keychain, never shown again."
        }
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            type="password"
            autoComplete="off"
            placeholder={
              data?.configured
                ? "Stored: enter a new one to replace it"
                : SECRET_PLACEHOLDER[provider]
            }
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            aria-label={provider === "telegram" ? "Telegram bot token" : "Webhook URL"}
            className="font-mono text-xs sm:flex-1"
          />
          <div className="flex gap-2">
            <Button
              disabled={!secret.trim() || busy}
              onClick={() => save.mutate({ secret: secret.trim() })}
            >
              Save
            </Button>
            {data?.configured && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => save.mutate({ secret: null })}
              >
                <Trash2 /> Clear
              </Button>
            )}
          </div>
        </div>
      </SettingRow>
      {provider === "telegram" && (
        <SettingRow
          stacked
          label="Chat id"
          help="The chat or group the bot posts to (it can be a negative number for a group)."
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              placeholder={data?.telegramChatId ?? "e.g. 123456789"}
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              aria-label="Telegram chat id"
              className="sm:flex-1"
            />
            <Button
              disabled={!chatId.trim() || busy}
              onClick={() => save.mutate({ telegramChatId: chatId.trim() })}
            >
              Save
            </Button>
          </div>
        </SettingRow>
      )}
      <SettingRow
        label="Test"
        help={data?.lastError ?? "Send a test message to check the settings."}
      >
        <Button
          variant="outline"
          disabled={!data?.configured || test.isPending}
          onClick={() => test.mutate()}
        >
          <Send /> Send test
        </Button>
      </SettingRow>
      <SettingRow label="Posted" help="Messages sent so far, and when the last one went.">
        <span className="text-[13px] text-muted-foreground">
          {data
            ? `${data.sent} sent${data.lastSentAt ? ` · last ${ago(data.lastSentAt)}` : ""}`
            : "…"}
        </span>
      </SettingRow>
    </SettingsSection>
  );
}
