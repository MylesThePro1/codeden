import type { WorkQueueEntry, WorkQueueKind } from "@codeden/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CircleDot, GitPullRequest, ListChecks, MessageSquare } from "lucide-react";
import { useState } from "react";
import {
  ChecksBadge,
  GithubUnavailable,
  LabelChip,
  ReviewDecisionBadge,
} from "@/components/github/github-bits";
import { PrDetailsView } from "@/components/github/pr-details";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { ago } from "@/lib/format";
import { platform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { PageHeader } from "./page-header";

const FILTERS: {
  id: WorkQueueKind;
  label: string;
  count: (c: { issues: number; prs: number; failingChecks: number }) => number;
}[] = [
  { id: "all", label: "All", count: (c) => c.issues + c.prs },
  { id: "issue", label: "Issues", count: (c) => c.issues },
  { id: "pr", label: "PRs", count: (c) => c.prs },
  { id: "failing_checks", label: "Red CI", count: (c) => c.failingChecks },
];

const EMPTY: Record<WorkQueueKind, string> = {
  all: "No open issues or pull requests in any project.",
  issue: "No open issues in any project.",
  pr: "No open pull requests in any project.",
  failing_checks: "No failing checks on open pull requests.",
};

function IssueRow({ entry }: { entry: Extract<WorkQueueEntry, { kind: "issue" }> }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2" data-testid="work-queue-issue-row">
      <CircleDot className="size-3.5 shrink-0 text-status-done" />
      <button
        type="button"
        onClick={() => platform.openExternal(entry.url)}
        className="min-w-0 flex-1 text-left"
      >
        <span className="block truncate text-[13px] hover:underline">
          {entry.title} <span className="text-muted-foreground">#{entry.number}</span>
        </span>
        <span className="flex items-center gap-1.5 text-3xs text-muted-foreground">
          {entry.projectName} · {entry.author ?? "unknown"} · updated {ago(entry.updatedAt)}
          {entry.comments > 0 && (
            <span className="inline-flex items-center gap-0.5">
              · <MessageSquare className="size-2.5" /> {entry.comments}
            </span>
          )}
        </span>
      </button>
      <span className="hidden max-w-56 flex-wrap justify-end gap-1 sm:flex">
        {entry.labels.slice(0, 4).map((l) => (
          <LabelChip key={l} name={l} />
        ))}
      </span>
      {entry.sessionIds[0] && (
        <Link
          to="/sessions/$sessionId"
          params={{ sessionId: entry.sessionIds[0] }}
          className="inline-flex shrink-0 items-center gap-0.5 text-3xs text-primary hover:underline"
        >
          Session <ArrowUpRight className="size-3" />
        </Link>
      )}
    </div>
  );
}

function PrRow({
  entry,
  onOpen,
}: {
  entry: Extract<WorkQueueEntry, { kind: "pr" }>;
  onOpen: () => void;
}) {
  const failing = entry.checks.state === "failure";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/40"
      data-testid="work-queue-pr-row"
    >
      <GitPullRequest className={cn("size-3.5 shrink-0", failing && "text-status-failed")} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">
          {entry.title} <span className="text-muted-foreground">#{entry.number}</span>
        </span>
        <span className="block truncate text-3xs text-muted-foreground">
          {entry.projectName} · {entry.author ?? "unknown"} · {entry.headBranch} · updated{" "}
          {ago(entry.updatedAt)}
          {entry.state === "draft" && " · Draft"}
          {failing && <span className="text-status-failed"> · checks failing</span>}
        </span>
      </span>
      <ReviewDecisionBadge decision={entry.reviewDecision} />
      <ChecksBadge checks={{ ...entry.checks, checks: [] }} />
      {entry.sessionId && (
        <span className="rounded-full border border-primary/30 px-1.5 py-px text-3xs text-primary">
          session
        </span>
      )}
    </button>
  );
}

/**
 * The all-projects work queue: every GitHub project's open issues, PRs and red CI in one
 * paged list (newest updated first), with the red-CI view one tab away.
 */
export function WorkQueuePage() {
  const client = useClient();
  const [kind, setKind] = useState<WorkQueueKind>("all");
  const [openPrId, setOpenPrId] = useState<string | null>(null);
  const queue = useInfiniteQuery({
    queryKey: ["github", "work-queue", kind],
    queryFn: ({ pageParam }) =>
      client.github.workQueue({ kind, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const pages = queue.data?.pages ?? [];
  const entries = pages.flatMap((p) => p.entries);
  const counts = pages[0]?.counts;
  const connection = pages[0]?.connection;

  return (
    <>
      <PageHeader
        icon={<ListChecks />}
        title="Work queue"
        meta={
          counts
            ? `${counts.issues} issues · ${counts.prs} PRs · ${counts.failingChecks} red CI · ${counts.projects} projects`
            : "Loading…"
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div
          className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 sm:py-6"
          data-testid="work-queue"
        >
          {connection && !connection.connected ? (
            <GithubUnavailable connection={connection} />
          ) : (
            <>
              <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1 text-[13px] sm:flex sm:w-fit sm:flex-wrap">
                {FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setKind(f.id)}
                    aria-pressed={kind === f.id}
                    className={cn(
                      "flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11",
                      kind === f.id && "bg-card font-medium text-foreground shadow-xs",
                    )}
                  >
                    {f.label}
                    {counts && (
                      <span
                        className={cn(
                          "text-3xs tabular-nums opacity-70",
                          f.id === "failing_checks" &&
                            counts.failingChecks > 0 &&
                            "text-status-failed opacity-100",
                        )}
                      >
                        {f.count(counts)}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              {queue.isPending ? (
                <div
                  role="status"
                  aria-label="Loading the work queue"
                  aria-busy
                  className="space-y-3"
                >
                  <Skeleton className="h-24 w-full rounded-xl" />
                  <Skeleton className="h-24 w-full rounded-xl" />
                </div>
              ) : queue.isError ? (
                <div
                  role="alert"
                  className="flex flex-col items-start gap-2 rounded-xl border border-border bg-card p-4"
                >
                  <p className="text-sm font-medium">Couldn't load the work queue</p>
                  <p className="text-2xs text-muted-foreground">{queue.error.message}</p>
                  <Button variant="outline" size="xs" onClick={() => void queue.refetch()}>
                    Try again
                  </Button>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                    {entries.length > 0 ? (
                      entries.map((entry) =>
                        entry.kind === "issue" ? (
                          <IssueRow
                            key={`issue:${entry.projectId}:${entry.number}`}
                            entry={entry}
                          />
                        ) : (
                          <PrRow
                            key={entry.id}
                            entry={entry}
                            onOpen={() => setOpenPrId(entry.id)}
                          />
                        ),
                      )
                    ) : (
                      <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                        {EMPTY[kind]}
                      </p>
                    )}
                  </div>
                  {queue.hasNextPage && (
                    <div className="mt-4 flex justify-center">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void queue.fetchNextPage()}
                        disabled={queue.isFetchingNextPage}
                      >
                        {queue.isFetchingNextPage ? "Loading…" : "Load more"}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      <Dialog open={Boolean(openPrId)} onOpenChange={(o) => !o && setOpenPrId(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              Pull request {openPrId ? `#${openPrId.split(":").at(-1)}` : ""}
            </DialogTitle>
          </DialogHeader>
          {openPrId && <PrDetailsView prId={openPrId} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
