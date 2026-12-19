import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, CircleAlert, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { SecretField } from "./secret-field";
import { SettingRow, SettingsSection } from "./settings-ui";

/**
 * Forge connections (§9): the `gh` login CodeDen reads at runtime for GitHub, the keychain
 * token it reads for Bitbucket, and which projects use them.
 */
export function GithubSettings() {
  const client = useClient();
  const projects = useSnapshotData((s) => s.projects, []);
  const { data, isFetching, refetch, error } = useQuery({
    queryKey: ["github", "connection"],
    queryFn: () => client.github.connection(),
  });
  const connected = data?.connected ?? false;
  return (
    <SettingsSection
      title="GitHub"
      description="Issues, pull requests and checks use the token from the GitHub CLI (`gh auth token`), or for Gitea/Forgejo projects your Gitea CLI (`tea`) login or a stored Gitea token, read at runtime and never stored by CodeDen."
    >
      <SettingRow
        label="Connection"
        help={
          error
            ? error.message
            : connected
              ? `Signed in${data?.login ? ` as ${data.login}` : ""} via ${
                  data?.source === "keychain"
                    ? "the OS keychain"
                    : data?.source === "tea"
                      ? "the Gitea CLI"
                      : "the GitHub CLI"
                }.`
              : (data?.message ?? "Checking…")
        }
      >
        <div className="flex items-center gap-2" data-testid="github-connection">
          <span
            className={cn(
              "inline-flex items-center gap-1 text-xs",
              connected ? "text-status-done" : "text-status-waiting",
            )}
          >
            {connected ? (
              <CheckCircle2 className="size-3.5" />
            ) : (
              <CircleAlert className="size-3.5" />
            )}
            {data ? (connected ? "Connected" : "Not connected") : "…"}
          </span>
          <Button size="sm" variant="outline" onClick={() => void refetch()} disabled={isFetching}>
            <RefreshCw className={cn(isFetching && "animate-spin")} /> Re-check
          </Button>
        </div>
      </SettingRow>
      <SettingRow
        label="Bitbucket token"
        help="A Bitbucket Cloud token kept in the OS keychain; sent as a bearer token and never shown in transcripts or logs. Bitbucket projects are read-only in this slice."
      >
        <SecretField secret="bitbucket.token" label="Bitbucket token" />
      </SettingRow>
      <SettingRow
        label="Gitea token"
        help="Optional, when no tea login supplies one. Stored in the OS keychain, never sent anywhere but its server."
      >
        <SecretField secret="gitea.token" label="Gitea token" />
      </SettingRow>
      {projects.map((p) => (
        <SettingRow
          key={p.id}
          label={p.name}
          help={
            p.kind === "github"
              ? `${p.github.owner}/${p.github.repo} on ${p.github.forge === "gitea" ? "Gitea/Forgejo" : "GitHub"}`
              : p.kind === "bitbucket"
                ? `${p.bitbucket.workspace}/${p.bitbucket.repo}`
                : "No forge remote"
          }
        >
          <span className="text-2xs text-muted-foreground">
            {p.kind === "github"
              ? "Issue and PR flow"
              : p.kind === "bitbucket"
                ? "Issues and PRs (read-only)"
                : "Local only"}
          </span>
        </SettingRow>
      ))}
    </SettingsSection>
  );
}
