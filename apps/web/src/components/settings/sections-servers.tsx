import type { CodedenDesktopServersApi, RemoteServerView } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { platform } from "@/lib/platform";
import { SettingsSection } from "./settings-ui";

/**
 * Settings > App > Other servers (§17): CodeDen servers on other machines that the desktop
 * app opens in their own windows. The server on this computer stays the app's own and the
 * default; nothing here relays or exposes either side beyond what the server already allows.
 */
export function RemoteServersSettings() {
  const api = platform.remoteServers;
  return api ? <RemoteServersCard api={api} /> : null;
}

function statusText(server: RemoteServerView): string {
  const health = server.health;
  if (health.checkedAt === null) return "Not checked yet";
  if (!health.reachable) return "Unreachable";
  return health.version ? `Online · v${health.version}` : "Online";
}

function RemoteServersCard({ api }: { api: CodedenDesktopServersApi }) {
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ["desktop", "servers"],
    queryFn: () => api.list(),
    refetchInterval: 15_000,
  });
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["desktop", "servers"] });

  const add = useMutation({
    mutationFn: () =>
      api.add({
        name: name.trim(),
        url: url.trim(),
        ...(token.trim() ? { token: token.trim() } : {}),
      }),
    onSuccess: (result) => {
      if (!result) {
        setProblem("The app did not answer.");
        return;
      }
      if (!result.ok) {
        setProblem(result.problem);
        return;
      }
      setProblem(null);
      setName("");
      setUrl("");
      setToken("");
      invalidate();
    },
    onError: (error) => setProblem(error.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.remove(id),
    onSuccess: invalidate,
  });
  const open = useMutation({ mutationFn: (id: string) => api.open(id) });

  const servers = state.data?.servers ?? [];
  const canAdd = name.trim().length > 0 && url.trim().length > 0 && !add.isPending;
  return (
    <SettingsSection
      title="Other servers"
      description="Open a CodeDen server on another machine in its own window, next to this one."
    >
      {servers.length === 0 && (
        <p className="px-4 py-3 text-2xs text-muted-foreground">
          No other servers yet. Add the address of a CodeDen server on another machine.
        </p>
      )}
      {servers.map((server) => (
        <div key={server.id} className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[13.5px] font-medium">
              {server.name}
              <span className="text-2xs font-normal text-muted-foreground">
                {statusText(server)}
              </span>
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              {server.url}
              {server.hasToken ? " · saved token" : ""}
            </div>
            {server.warning && (
              <div className="mt-0.5 text-2xs text-status-waiting">{server.warning}</div>
            )}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="outline" onClick={() => open.mutate(server.id)}>
              Open
            </Button>
            <Button size="sm" variant="ghost" onClick={() => remove.mutate(server.id)}>
              Remove
            </Button>
          </div>
        </div>
      ))}
      {state.data?.secrets === "memory" && (
        <p className="px-4 py-3 text-2xs text-status-waiting">
          The OS keychain is not available here: a saved token lasts only until CodeDen quits.
        </p>
      )}
      <form
        className="space-y-3 px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (canAdd) add.mutate();
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            aria-label="Server name"
            placeholder="Name (Build box)"
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
          <Input
            aria-label="Server address"
            placeholder="https://my-server.example.com"
            value={url}
            spellCheck={false}
            autoCapitalize="none"
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
        <Input
          aria-label="Install token"
          type="password"
          autoComplete="off"
          placeholder="Install token (only for a server on this computer)"
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
        <p className="text-2xs text-muted-foreground">
          A server on another machine needs network access turned on there (or your own tunnel or
          VPN), and signs you in with its own password. The install token works only on the server's
          own computer. CodeDen never relays it: the address is yours.
        </p>
        {problem && (
          <p role="alert" className="text-2xs text-destructive">
            {problem}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <Button size="sm" type="submit" disabled={!canAdd}>
            Add server
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}
