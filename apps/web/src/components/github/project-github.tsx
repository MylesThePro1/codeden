import type { GithubIssue, GithubPr, Project } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CircleDot, MessageSquare, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PrBadge, rowList, SectionHeading } from "@/components/common/bits";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import type { GithubState } from "@/lib/api/feature-apis";
import { ago, until } from "@/lib/format";
import { platform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { ChecksBadge, GithubUnavailable, LabelChip, ReviewDecisionBadge } from "./github-bits";
import { PrDetailsView } from "./pr-details";
import { CheckRemoteButton, RemoteWarningBanner } from "./remote-check";

const STATES: GithubState[] = ["open", "closed", "all"];

export function PrRow({
  pr,
  onOpen,
  staleSince,
}: {
  pr: GithubPr;
  onOpen: () => void;
  /** Set while sync is rate-limited: the row's badges are frozen at this sync, not live. */
  staleSince?: string | null;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/40"
      data-testid="github-pr-row"
    >
      <PrBadge pr={pr} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{pr.title}</span>
        <span className="block truncate text-3xs text-muted-foreground">
          {pr.author ?? "unknown"} · {pr.headBranch} · updated {ago(pr.updatedAt)}
          {staleSince && <span data-testid="github-pr-stale"> · stale since {staleSince}</span>}
        </span>
      </span>
      <ReviewDecisionBadge decision={pr.reviewDecision} />
      <ChecksBadge checks={pr.checks} />
      {pr.sessionId && (
        <span className="rounded-full bg-muted px-2 py-px text-2xs text-foreground/85">
          session
        </span>
      )}
    </button>
  );
}

export function IssueRow({ issue }: { issue: GithubIssue }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2" data-testid="github-issue-row">
      <CircleDot
        className={cn(
          "size-3.5 shrink-0",
          issue.state === "open" ? "text-status-done" : "text-chart-4",
        )}
      />
      <button
        type="button"
        onClick={() => platform.openExternal(issue.url)}
        className="min-w-0 flex-1 text-left"
      >
        <span className="block truncate text-[13px] hover:underline">
          {issue.title} <span className="text-muted-foreground">#{issue.number}</span>
        </span>
        <span className="flex items-center gap-1.5 text-3xs text-muted-foreground">
          {issue.author ?? "unknown"} · updated {ago(issue.updatedAt)}
          {issue.comments > 0 && (
            <span className="inline-flex items-center gap-0.5">
              · <MessageSquare className="size-2.5" /> {issue.comments}
            </span>
          )}
        </span>
      </button>
      <span className="hidden max-w-56 flex-wrap justify-end gap-1 sm:flex">
        {issue.labels.slice(0, 4).map((l) => (
          <LabelChip key={l} name={l} />
        ))}
      </span>
      {issue.sessionIds[0] && (
        <Link
          to="/sessions/$sessionId"
          params={{ sessionId: issue.sessionIds[0] }}
          className="inline-flex items-center gap-0.5 text-3xs link"
        >
          Session <ArrowUpRight className="size-3" />
        </Link>
      )}
    </div>
  );
}

export function ListBox({ children, empty }: { children: React.ReactNode[]; empty: string }) {
  return (
    <div className={rowList}>
      {children.length > 0 ? (
        children
      ) : (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}

/**
 * Project forge tab (§9): pull requests and issues with labels, status and checks. GitHub is
 * the full flow; Bitbucket keeps the read-only projection (its PR rows open on the forge), and
 * Azure DevOps opens the same PR details and merge dialog once its PAT is configured.
 */
export function ProjectGithub({ project }: { project: Project }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [state, setState] = useState<GithubState>("open");
  const [openPr, setOpenPr] = useState<GithubPr | null>(null);
  const azure = project.kind === "local" && Boolean(project.azureDevOps);
  const forge = project.kind === "github" || project.kind === "bitbucket" || azure;
  const bitbucket = project.kind === "bitbucket";
  const azureLabel =
    project.kind === "local" && project.azureDevOps
      ? `${project.azureDevOps.organization}/${project.azureDevOps.project}/${project.azureDevOps.repo}`
      : "";
  const prs = useQuery({
    queryKey: ["github", "prs", project.id, state],
    queryFn: () => client.github.prs(project.id, state),
    enabled: forge,
  });
  const issues = useQuery({
    queryKey: ["github", "issues", project.id, state],
    queryFn: () => client.github.issues(project.id, state),
    enabled: forge,
  });
  const sync = useMutation({
    mutationFn: () => client.github.sync(project.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["github"] }),
    onError: (e) => toast.error("Sync failed", { description: e.message }),
  });

  if (!forge) {
    return <GithubUnavailable localOnly action={<CheckRemoteButton projectId={project.id} />} />;
  }
  const connection = prs.data?.connection ?? issues.data?.connection;
  // Azure-backed local projects may have synced items even when no PAT is configured now.
  if (!azure && connection && !connection.connected) {
    return <GithubUnavailable connection={connection} />;
  }
  const azureConnected = azure && Boolean(connection?.connected);
  const readOnly = bitbucket || (azure && !azureConnected);
  const syncStatus = prs.data?.sync;
  const lastSuccess = syncStatus?.lastSuccessfulSyncAt ?? syncStatus?.lastSyncAt ?? null;
  const staleSince = syncStatus?.rateLimited && lastSuccess ? ago(lastSuccess) : null;
  // The pause is held until the first successful post-reset sync, so the reset can already
  // be in the past while the banner still shows.
  const resetPassed = syncStatus?.rateLimitResetAt
    ? Date.parse(syncStatus.rateLimitResetAt) <= Date.now()
    : false;

  return (
    <div className="space-y-6" data-testid="project-github">
      <RemoteWarningBanner project={project} />
      {azure && (
        <p className="rounded-lg border border-border bg-card/50 px-3 py-2 text-xs text-muted-foreground">
          Azure DevOps: showing synced work items and pull requests for{" "}
          <span className="font-medium text-foreground/85">{azureLabel}</span>.
          {azureConnected
            ? " Pull requests open here with their files, checks, reviews and merge."
            : " Connect an Azure DevOps personal access token to open pull requests and merge."}
        </p>
      )}
      {azure && connection && !connection.connected && (
        <p
          className="rounded-lg border border-status-waiting/40 bg-card/50 px-3 py-2 text-xs text-muted-foreground"
          data-testid="azure-disconnected"
        >
          Azure DevOps is not connected — showing synced items only.{" "}
          {connection.message ?? "Add an Azure DevOps personal access token in Settings."}
        </p>
      )}
      {syncStatus?.rateLimited && (
        <p
          className="rounded-lg border border-status-waiting/40 px-3 py-2 text-xs text-muted-foreground"
          data-testid="github-sync-rate-limited"
        >
          {resetPassed ? (
            <>
              Rate limited — the limit reset at {syncStatus.rateLimitResetAt}, waiting for the first
              successful sync since.
            </>
          ) : (
            <>
              Rate limited — sync paused until{" "}
              {syncStatus.rateLimitResetAt ? until(syncStatus.rateLimitResetAt) : "the reset"}
              {syncStatus.rateLimitResetAt && ` (${syncStatus.rateLimitResetAt})`}.
            </>
          )}{" "}
          {lastSuccess && <>Last successful sync {ago(lastSuccess)}. </>}State below is from that
          sync and may be stale.
        </p>
      )}
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-0.5 rounded-lg border border-border bg-card/50 p-0.5 text-xs">
          {STATES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setState(s)}
              className={cn(
                "h-7 rounded-md px-2.5 capitalize text-muted-foreground hover:text-foreground",
                state === s && "bg-accent text-foreground",
              )}
            >
              {s}
            </button>
          ))}
        </div>
        <span className="ml-auto text-3xs text-muted-foreground">
          {syncStatus?.rateLimited
            ? resetPassed
              ? "Paused — awaiting first sync after reset"
              : `Paused until ${syncStatus.rateLimitResetAt ? until(syncStatus.rateLimitResetAt) : "reset"}`
            : syncStatus?.lastError
              ? `Sync error: ${syncStatus.lastError}`
              : lastSuccess
                ? `Synced ${ago(lastSuccess)}`
                : "Not synced yet"}
        </span>
        <Button size="xs" variant="outline" onClick={() => sync.mutate()} disabled={sync.isPending}>
          <RefreshCw className={cn(sync.isPending && "animate-spin")} /> Sync
        </Button>
      </div>
      <section>
        <SectionHeading count={prs.data?.prs.length ?? 0}>Pull requests</SectionHeading>
        {prs.isLoading ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : (
          <ListBox empty="No pull requests.">
            {(prs.data?.prs ?? []).map((pr) => (
              <PrRow
                key={pr.id}
                pr={pr}
                onOpen={() => (readOnly ? platform.openExternal(pr.url) : setOpenPr(pr))}
                staleSince={staleSince}
              />
            ))}
          </ListBox>
        )}
      </section>
      <section>
        <SectionHeading count={issues.data?.issues.length ?? 0}>Issues</SectionHeading>
        {issues.isLoading ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : (
          <ListBox empty="No issues.">
            {(issues.data?.issues ?? []).map((issue) => (
              <IssueRow key={issue.number} issue={issue} />
            ))}
          </ListBox>
        )}
      </section>
      <Dialog open={!readOnly && Boolean(openPr)} onOpenChange={(o) => !o && setOpenPr(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Pull request #{openPr?.number}</DialogTitle>
          </DialogHeader>
          {openPr && (
            <PrDetailsView
              prId={openPr.id}
              forge={azure ? "azure_devops" : "github"}
              readOnly={readOnly}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
