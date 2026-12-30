import type { RemoteAgentScope, RemoteAgentStatus } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, Plus, RefreshCw, Shield, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { copyWithFeedback } from "@/lib/copy";
import { ago } from "@/lib/format";
import { RowSwitch, SettingRow, SettingsSection } from "./settings-ui";

export const REMOTE_AGENTS_KEY = ["remote-agents"] as const;
const DOCS_URL = "https://github.com/MylesThePro1/codeden/blob/main/docs/remote-agents.md";

function TokenRow({
  token,
  pending,
  onRevoke,
}: {
  token: RemoteAgentStatus["tokens"][number];
  pending: boolean;
  onRevoke: () => void;
}) {
  const revoked = token.revokedAt !== null;
  return (
    <li
      data-testid="remote-agent-token"
      className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 ${revoked ? "opacity-50" : ""}`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium">
          <span className="truncate">{token.label}</span>
          {token.scopes.map((scope) => (
            <span
              key={scope}
              className="rounded-md bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground"
            >
              {scope === "read" ? "Read" : "Control"}
            </span>
          ))}
          {revoked && <span className="text-2xs font-medium text-muted-foreground">Revoked</span>}
        </div>
        <p className="mt-1 text-2xs text-muted-foreground">
          Created {ago(token.createdAt)} · Last used{" "}
          {token.lastUsedAt ? ago(token.lastUsedAt) : "Never"}
        </p>
      </div>
      {!revoked && (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          aria-label={`Revoke ${token.label}`}
          onClick={onRevoke}
        >
          <Trash2 /> Revoke
        </Button>
      )}
    </li>
  );
}

export function RemoteAgentsSettings() {
  const client = useClient();
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<RemoteAgentScope[]>(["read"]);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const { data, error, isPending, refetch } = useQuery({
    queryKey: REMOTE_AGENTS_KEY,
    queryFn: () => client.remoteAgents.status(),
    refetchInterval: 30_000,
  });
  const apply = (status: RemoteAgentStatus) => {
    queryClient.setQueryData(REMOTE_AGENTS_KEY, status);
    setMutationError(null);
  };
  const policy = useMutation({
    mutationFn: (next: { enabled: boolean; allowRemote: boolean }) =>
      client.remoteAgents.setPolicy(next),
    onSuccess: apply,
    onError: (cause) => setMutationError(cause.message),
  });
  const create = useMutation({
    mutationFn: () => client.remoteAgents.createToken({ label: label.trim(), scopes }),
    onSuccess: async (result) => {
      setCreatedSecret(result.token);
      setLabel("");
      apply(await client.remoteAgents.status());
    },
    onError: (cause) => setMutationError(cause.message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => client.remoteAgents.revokeToken(id),
    onSuccess: apply,
    onError: (cause) => setMutationError(cause.message),
  });
  const pending = policy.isPending || create.isPending || revoke.isPending;

  if (isPending) {
    return (
      <SettingsSection title="Remote agents">
        <Skeleton className="m-4 h-24" />
      </SettingsSection>
    );
  }

  if (error || !data) {
    return (
      <SettingsSection title="Remote agents">
        <div className="space-y-3 p-4">
          <p role="alert" className="text-[13px] text-destructive">
            {error instanceof Error ? error.message : "Couldn't load remote-agent settings."}
          </p>
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            <RefreshCw /> Try again
          </Button>
        </div>
      </SettingsSection>
    );
  }

  const setScope = (scope: RemoteAgentScope, checked: boolean) => {
    if (scope === "control") {
      setScopes(checked ? ["read", "control"] : ["read"]);
      return;
    }
    if (scopes.includes("control")) return;
    setScopes(checked ? ["read"] : []);
  };

  return (
    <SettingsSection
      title="Remote agents"
      description="Manage scoped MCP tokens for agents that act for you. Access is off by default."
    >
      {mutationError && (
        <p role="alert" className="px-4 pt-3 text-[13px] text-destructive">
          {mutationError}
        </p>
      )}
      <SettingRow
        label="Enable remote agent access"
        help="Allow scoped tokens to connect to CodeDen's remote MCP endpoint on this computer."
      >
        <RowSwitch
          aria-label="Enable remote agent access"
          checked={data.enabled}
          disabled={pending}
          onCheckedChange={(enabled) => policy.mutate({ enabled, allowRemote: data.allowRemote })}
        />
      </SettingRow>
      <SettingRow
        label="Allow other devices to use tokens"
        help="This also needs a network path: turn on Network access, or configure your own VPN or proxy."
      >
        <RowSwitch
          aria-label="Allow other devices to use tokens"
          checked={data.allowRemote}
          disabled={pending}
          onCheckedChange={(allowRemote) => policy.mutate({ enabled: data.enabled, allowRemote })}
        />
      </SettingRow>
      <SettingRow
        label="MCP endpoint"
        help={
          data.networkEnabled
            ? "Network access is on."
            : "Network access is off; this endpoint is available on this computer only."
        }
        stacked
      >
        <div className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 flex-1 break-all rounded-lg bg-muted px-2.5 py-2 font-mono text-xs text-muted-foreground">
            {data.endpoint}
          </code>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="Copy MCP endpoint"
            onClick={() => void copyWithFeedback(data.endpoint, "Endpoint copied")}
          >
            <Copy />
          </Button>
        </div>
      </SettingRow>
      <div className="border-t border-border px-4 py-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-medium">Scoped tokens</h3>
            <p className="mt-0.5 text-2xs text-muted-foreground">
              Secrets are shown only when created. Control access includes read access.
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setCreatedSecret(null);
              void refetch();
            }}
          >
            <RefreshCw /> Refresh tokens
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label
            htmlFor="remote-agent-token-label"
            className="min-w-40 flex-1 space-y-1 text-2xs font-medium text-muted-foreground"
          >
            Token label
            <Input
              id="remote-agent-token-label"
              aria-label="Token label"
              value={label}
              maxLength={100}
              placeholder="e.g. laptop-claude"
              onChange={(event) => setLabel(event.currentTarget.value)}
              disabled={pending}
            />
          </label>
          <fieldset className="flex h-8 items-center gap-3 rounded-lg border border-border px-2.5">
            <legend className="sr-only">Token scopes</legend>
            {(["read", "control"] as const).map((scope) => (
              <label key={scope} className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  aria-label={scope === "read" ? "Read" : "Control"}
                  checked={scopes.includes(scope)}
                  disabled={pending || (scope === "read" && scopes.includes("control"))}
                  onChange={(event) => setScope(scope, event.currentTarget.checked)}
                  className="size-3.5 accent-primary"
                />
                {scope === "read" ? "Read" : "Control"}
              </label>
            ))}
          </fieldset>
          <Button
            size="sm"
            disabled={pending || !label.trim() || scopes.length === 0}
            onClick={() => {
              setCreatedSecret(null);
              setMutationError(null);
              create.mutate();
            }}
          >
            <Plus /> Create token
          </Button>
        </div>
        {createdSecret && (
          <div className="mt-3 space-y-2 rounded-xl border border-status-waiting/30 bg-status-waiting/5 p-3">
            <p className="text-[13px] font-medium text-status-waiting">
              Save it now — it won&apos;t be shown again.
            </p>
            <div className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 select-all break-all rounded-lg bg-background px-2.5 py-2 font-mono text-xs">
                {createdSecret}
              </code>
              <Button
                size="icon-sm"
                variant="outline"
                aria-label="Copy new token"
                onClick={() => void copyWithFeedback(createdSecret, "Token copied")}
              >
                <Copy />
              </Button>
            </div>
          </div>
        )}
      </div>
      <ul
        data-testid="remote-agent-token-list"
        className="divide-y divide-border border-t border-border"
      >
        {data.tokens.length === 0 ? (
          <li className="px-4 py-3 text-[13px] text-muted-foreground">
            No tokens yet. Create one for the MCP client you want to connect.
          </li>
        ) : (
          data.tokens.map((token) => (
            <TokenRow
              key={token.id}
              token={token}
              pending={pending}
              onRevoke={() => revoke.mutate(token.id)}
            />
          ))
        )}
      </ul>
      <div className="border-t border-border px-4 py-3">
        <a
          href={DOCS_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-[13px] text-primary underline-offset-4 hover:underline"
        >
          <Shield className="size-3.5" /> Client setup guide <ExternalLink className="size-3" />
        </a>
      </div>
    </SettingsSection>
  );
}
