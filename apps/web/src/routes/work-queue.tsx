import type { WorkQueueEntry, WorkQueueKind, WorkQueueProject } from "@codeden/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CircleDot, GitPullRequest, ListChecks, MessageSquare } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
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

const AGES: { id: number | null; label: string }[] = [
  { id: null, label: "Any age" },
  { id: 7, label: "Older than 7 days" },
  { id: 30, label: "Older than 30 days" },
  { id: 90, label: "Older than 90 days" },
];

const entryKey = (e: WorkQueueEntry) => `${e.projectId}:${e.kind}:${e.number}`;

/** How a row's project sync freshness reads; stale/never-synced rows are labelled, never live. */
function syncLabel(project: WorkQueueProject | undefined): string | null {
  if (!project) return null;
  if (project.sync === "stale") {
    return project.lastSyncAt ? `Sync stale · synced ${ago(project.lastSyncAt)}` : "Sync stale";
  }
  if (project.sync === "never_synced") return "Not synced yet";
  return null;
}

function SyncNote({ project }: { project: WorkQueueProject | undefined }) {
  const text = syncLabel(project);
  if (!text) return null;
  return <span className="text-status-waiting">· {text}</span>;
}

interface RowActionHandlers {
  sent: boolean;
  busy: "pm" | "factory" | null;
  onSendToPm: (entry: WorkQueueEntry) => void;
  onStartFactory: (entry: WorkQueueEntry) => void;
}

/** Send-to-PM and start-in-factory actions for one row (factory disabled carries its reason). */
function RowActions({
  entry,
  project,
  sent,
  busy,
  onSendToPm,
  onStartFactory,
}: {
  entry: WorkQueueEntry;
  project: WorkQueueProject | undefined;
} & RowActionHandlers) {
  const factoryEnabled = project?.factoryEnabled ?? false;
  const factoryReason = project?.factoryBlockedBy ?? "Factory is unavailable for this project";
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="px-1.5 text-[11px]"
        disabled={busy !== null || sent}
        title={sent ? "Already sent to this project's PM" : "Hand this to the project's PM"}
        aria-label={sent ? "Already sent to the PM" : "Send to PM"}
        onClick={() => onSendToPm(entry)}
        data-testid="work-queue-send-to-pm"
      >
        {busy === "pm" ? "Sending…" : sent ? "Sent to PM" : "Send to PM"}
      </Button>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="px-1.5 text-[11px]"
        disabled={busy !== null || !factoryEnabled}
        title={factoryEnabled ? "Start factory work on this" : factoryReason}
        aria-label={
          factoryEnabled ? "Start in factory" : `Start in factory unavailable: ${factoryReason}`
        }
        onClick={() => onStartFactory(entry)}
        data-testid="work-queue-start-factory"
      >
        {busy === "factory" ? "Starting…" : "Start in factory"}
      </Button>
    </span>
  );
}

function SessionLink({ sessionId }: { sessionId: string | undefined }) {
  if (!sessionId) return null;
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId }}
      className="inline-flex shrink-0 items-center gap-0.5 text-3xs text-primary hover:underline"
    >
      Session <ArrowUpRight className="size-3" />
    </Link>
  );
}

function IssueRow({
  entry,
  project,
  actions,
}: {
  entry: Extract<WorkQueueEntry, { kind: "issue" }>;
  project: WorkQueueProject | undefined;
  actions: RowActionHandlers;
}) {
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
        <span
          className="flex items-center gap-1.5 text-3xs text-muted-foreground"
          title={`Waiting unchanged since ${entry.waitingSince}`}
        >
          {entry.projectName} · {entry.author ?? "unknown"} · updated {ago(entry.updatedAt)}
          <SyncNote project={project} />
          {entry.comments > 0 && (
            <span className="inline-flex items-center gap-0.5">
              · <MessageSquare className="size-2.5" /> {entry.comments}
            </span>
          )}
        </span>
      </button>
      <span className="hidden max-w-56 flex-wrap justify-end gap-1 lg:flex">
        {entry.labels.slice(0, 4).map((l) => (
          <LabelChip key={l} name={l} />
        ))}
      </span>
      <SessionLink sessionId={entry.linkedSessionIds[0]} />
      <RowActions entry={entry} project={project} {...actions} />
    </div>
  );
}

function PrRow({
  entry,
  project,
  actions,
  onOpen,
}: {
  entry: Extract<WorkQueueEntry, { kind: "pr" }>;
  project: WorkQueueProject | undefined;
  actions: RowActionHandlers;
  onOpen: () => void;
}) {
  const failing = entry.checks.state === "failure";
  const failedNames = entry.checks.failingChecks;
  return (
    <div className="flex items-stretch" data-testid="work-queue-pr-row">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-accent/40"
      >
        <GitPullRequest className={cn("size-3.5 shrink-0", failing && "text-status-failed")} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">
            {entry.title} <span className="text-muted-foreground">#{entry.number}</span>
          </span>
          <span
            className="block truncate text-3xs text-muted-foreground"
            title={`Waiting unchanged since ${entry.waitingSince}`}
          >
            {entry.projectName} · {entry.author ?? "unknown"} · {entry.headBranch} · updated{" "}
            {ago(entry.updatedAt)}
            {entry.state === "draft" && " · Draft"}
            <SyncNote project={project} />
            {failing && failedNames.length > 0 && (
              <span className="text-status-failed">
                {" "}
                · failed: {failedNames.slice(0, 2).join(", ")}
                {failedNames.length > 2 ? ` +${failedNames.length - 2} more` : ""}
              </span>
            )}
          </span>
        </span>
        <ReviewDecisionBadge decision={entry.reviewDecision} />
        <ChecksBadge checks={{ ...entry.checks, checks: [] }} />
      </button>
      <div className="flex shrink-0 items-center gap-1.5 pr-2">
        <SessionLink sessionId={entry.linkedSessionIds[0]} />
        <RowActions entry={entry} project={project} {...actions} />
      </div>
    </div>
  );
}

const selectClass = "h-8 rounded-lg border border-border bg-card px-2 text-xs text-foreground";

/**
 * The all-projects work queue: every project's open issues, PRs and red CI in one paged list
 * (newest updated first), with the red-CI view one tab away. Rows from stale or never-synced
 * projects are labelled as such; each row can be sent to its PM or started in its factory.
 */
export function WorkQueuePage() {
  const client = useClient();
  const [kind, setKind] = useState<WorkQueueKind>("all");
  const [projectId, setProjectId] = useState<string>("all");
  const [labelDraft, setLabelDraft] = useState("");
  const [label, setLabel] = useState<string | undefined>(undefined);
  const [olderThanDays, setOlderThanDays] = useState<number | null>(null);
  const [openPrId, setOpenPrId] = useState<string | null>(null);
  const [sentKeys, setSentKeys] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<{ key: string; action: "pm" | "factory" } | null>(null);
  const queue = useInfiniteQuery({
    queryKey: ["github", "work-queue", kind, projectId, label ?? "", olderThanDays ?? 0],
    queryFn: ({ pageParam }) =>
      client.github.workQueue({
        kind,
        ...(projectId !== "all" ? { projectId } : {}),
        ...(label ? { label } : {}),
        ...(olderThanDays !== null ? { olderThanDays } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const pages = queue.data?.pages ?? [];
  const entries = pages.flatMap((p) => p.entries);
  const counts = pages[0]?.counts;
  const connection = pages[0]?.connection;
  const projects = pages[0]?.projects ?? [];
  const projectById = new Map(projects.map((p) => [p.id, p]));

  const act = async (entry: WorkQueueEntry, action: "pm" | "factory", run: () => Promise<void>) => {
    setBusy({ key: entryKey(entry), action });
    try {
      await run();
    } finally {
      setBusy(null);
    }
  };

  const sendToPm = (entry: WorkQueueEntry) =>
    void act(entry, "pm", async () => {
      const res = await client.github.sendToPm({
        projectId: entry.projectId,
        kind: entry.kind,
        number: entry.number,
      });
      setSentKeys((prev) => new Set(prev).add(entryKey(entry)));
      if (res.status === "sent") {
        toast.success("Sent to the PM", {
          description: `${entry.projectName} · #${entry.number} ${entry.title}`,
        });
      } else {
        toast.info(res.reason ?? "Already sent to the PM");
      }
    }).catch((e: unknown) => {
      toast.error("Couldn't send to the PM", {
        description: e instanceof Error ? e.message : String(e),
      });
    });

  const startFactory = (entry: WorkQueueEntry) =>
    void act(entry, "factory", async () => {
      const res = await client.github.startFactoryItem({
        projectId: entry.projectId,
        kind: entry.kind,
        number: entry.number,
      });
      if (res.status === "already_in_factory") {
        toast.info("Factory", { description: res.reason });
      } else {
        toast.success(res.status === "admitted" ? "Let into the factory" : "Factory", {
          description: res.reason,
        });
      }
    }).catch((e: unknown) => {
      toast.error("Couldn't start factory work", {
        description: e instanceof Error ? e.message : String(e),
      });
    });

  const handlersFor = (entry: WorkQueueEntry): RowActionHandlers => ({
    sent: sentKeys.has(entryKey(entry)),
    busy: busy?.key === entryKey(entry) ? busy.action : null,
    onSendToPm: sendToPm,
    onStartFactory: startFactory,
  });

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
          className="mx-auto w-full max-w-4xl px-4 py-5 sm:px-6 sm:py-6"
          data-testid="work-queue"
        >
          {connection && !connection.connected ? (
            <GithubUnavailable connection={connection} />
          ) : (
            <>
              <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1 text-[13px] sm:flex sm:w-fit sm:flex-wrap">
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

              <div className="mb-6 flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="Project"
                  className={selectClass}
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  data-testid="work-queue-project-filter"
                >
                  <option value="all">All projects</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.kind === "local"
                        ? " · local-only"
                        : p.sync === "stale"
                          ? " · stale sync"
                          : p.sync === "never_synced"
                            ? " · not synced"
                            : ""}
                    </option>
                  ))}
                </select>
                <input
                  aria-label="Label"
                  className="h-8 w-36 rounded-lg border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground"
                  placeholder="Label (issues)"
                  value={labelDraft}
                  onChange={(e) => setLabelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setLabel(labelDraft.trim() || undefined);
                  }}
                  onBlur={() => setLabel(labelDraft.trim() || undefined)}
                  data-testid="work-queue-label-filter"
                />
                <select
                  aria-label="Age"
                  className={selectClass}
                  value={olderThanDays === null ? "" : String(olderThanDays)}
                  onChange={(e) =>
                    setOlderThanDays(e.target.value === "" ? null : Number(e.target.value))
                  }
                  data-testid="work-queue-age-filter"
                >
                  {AGES.map((a) => (
                    <option key={a.label} value={a.id === null ? "" : String(a.id)}>
                      {a.label}
                    </option>
                  ))}
                </select>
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
                            key={entryKey(entry)}
                            entry={entry}
                            project={projectById.get(entry.projectId)}
                            actions={handlersFor(entry)}
                          />
                        ) : (
                          <PrRow
                            key={entry.id}
                            entry={entry}
                            project={projectById.get(entry.projectId)}
                            actions={handlersFor(entry)}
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
