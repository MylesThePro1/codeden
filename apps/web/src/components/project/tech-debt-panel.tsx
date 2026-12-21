import type {
  Project,
  TechDebtAction,
  TechDebtFinding,
  TechDebtFindingRef,
  TechDebtView,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CircleDot, GitPullRequest, ListChecks } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SectionLabel } from "@/components/common/bits";
import { LabelChip } from "@/components/github/github-bits";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { ago } from "@/lib/format";
import { platform } from "@/lib/platform";
import { cn } from "@/lib/utils";

const key = (f: TechDebtFinding) => `${f.source}:${f.sourceRef}:${f.externalId}`;

/** The action variants without the finding they address (attached when it is sent). */
type FindingAction = TechDebtAction extends infer T
  ? T extends { finding: TechDebtFindingRef }
    ? Omit<T, "finding">
    : never
  : never;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const STATUS_STYLE: Record<TechDebtFinding["status"], string> = {
  open: "bg-status-waiting/15 text-status-waiting",
  fixed: "bg-status-done/15 text-status-done",
  dismissed: "bg-muted text-muted-foreground",
};

function Count({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "waiting" | "failed";
}) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <div
        className={cn(
          "text-lg font-semibold tabular-nums",
          value > 0 && tone === "waiting" && "text-status-waiting",
          value > 0 && tone === "failed" && "text-status-failed",
        )}
      >
        {value}
      </div>
      <div className="text-3xs text-muted-foreground">{label}</div>
    </div>
  );
}

function Counts({ view }: { view: TechDebtView }) {
  const c = view.counts;
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      <Count label="Open issues" value={c.openIssues} />
      <Count label="Stale issues" value={c.staleIssues} tone="waiting" />
      <Count label="Open PRs" value={c.openPrs} />
      <Count label="Stale PRs" value={c.stalePrs} tone="waiting" />
      <Count label="Red CI" value={c.failingPrs} tone="failed" />
      <Count label="Open findings" value={c.findingsOpen} />
    </div>
  );
}

function IssueRow({ view }: { view: TechDebtView }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {view.issues.slice(0, 12).map((issue) => (
        <button
          key={issue.number}
          type="button"
          onClick={() => platform.openExternal(issue.url)}
          className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/40"
        >
          <CircleDot className="size-3.5 shrink-0 text-status-done" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px]">
              {issue.title} <span className="text-muted-foreground">#{issue.number}</span>
            </span>
            <span className="block truncate text-3xs text-muted-foreground">
              updated {ago(issue.updatedAt)} · {issue.ageDays}d old
              {issue.stale && <span className="text-status-waiting"> · stale</span>}
              {issue.comments > 0 && ` · ${issue.comments} comments`}
            </span>
          </span>
          <span className="hidden max-w-56 flex-wrap justify-end gap-1 lg:flex">
            {issue.labels.slice(0, 4).map((label) => (
              <LabelChip key={label} name={label} />
            ))}
          </span>
        </button>
      ))}
    </div>
  );
}

function PrRow({ view }: { view: TechDebtView }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {view.prs.slice(0, 12).map((pr) => (
        <button
          key={pr.number}
          type="button"
          onClick={() => platform.openExternal(pr.url)}
          className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/40"
        >
          <GitPullRequest
            className={cn(
              "size-3.5 shrink-0",
              pr.checks === "failure" ? "text-status-failed" : "text-muted-foreground",
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px]">
              {pr.title} <span className="text-muted-foreground">#{pr.number}</span>
            </span>
            <span className="block truncate text-3xs text-muted-foreground">
              {pr.state === "draft" ? "draft · " : ""}updated {ago(pr.updatedAt)} · {pr.ageDays}d old
              {pr.stale && <span className="text-status-waiting"> · stale</span>}
              {pr.checks === "failure" && pr.failingChecks.length > 0 && (
                <span className="text-status-failed">
                  {" "}
                  · failed: {pr.failingChecks.slice(0, 2).join(", ")}
                </span>
              )}
            </span>
          </span>
          <span className="shrink-0 text-3xs text-muted-foreground">{pr.checks}</span>
        </button>
      ))}
    </div>
  );
}

function FindingRow({
  finding,
  onAction,
  busy,
}: {
  finding: TechDebtFinding;
  onAction: (action: FindingAction) => void;
  busy: boolean;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-2">
      <span
        className={cn(
          "mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-3xs font-medium",
          STATUS_STYLE[finding.status],
        )}
      >
        {finding.status}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-mono text-2xs text-muted-foreground">{finding.location}</div>
        <div className="text-[13px]">{finding.text}</div>
        <div className="flex flex-wrap gap-x-2 text-3xs text-muted-foreground">
          <span>{finding.sourceRef}</span>
          {finding.receipt && <span>receipt: {finding.receipt}</span>}
          {finding.pr && <span>PR: {finding.pr}</span>}
          {finding.reason && <span>reason: {finding.reason}</span>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {finding.status === "open" ? (
          <>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onAction({ action: "fixed" })}
            >
              Fixed
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onAction({ action: "dismiss", reason: "Dismissed from the panel" })}
            >
              Dismiss
            </Button>
          </>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => onAction({ action: "reopen" })}
          >
            Reopen
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Project page > Tech debt (#201): the existing GitHub signals (open and stale issues, stale
 * and red-CI PRs) with real counts, and the ledger of findings imported from an issue's LOW
 * checklist. Importing the same issue again adds only new lines; a finding's status is local.
 */
export function TechDebtPanel({ project }: { project: Project }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const viewKey = ["tech-debt", project.id];
  const view = useQuery({
    queryKey: viewKey,
    queryFn: () => client.github.techDebt(project.id),
  });
  const [issueRef, setIssueRef] = useState("");
  const [dismissing, setDismissing] = useState<TechDebtFinding | null>(null);
  const [reason, setReason] = useState("");

  const importDebt = useMutation({
    mutationFn: (issue: string) => client.github.importTechDebt(project.id, { issue }),
    onSuccess: ({ result, view: next }) => {
      queryClient.setQueryData(viewKey, next);
      setIssueRef("");
      toast.success(`${result.added} imported`, {
        description: `${result.alreadyKnown} already known · ${result.ignored} ignored`,
      });
    },
    onError: (error) =>
      toast.error("Couldn't import the issue", { description: message(error) }),
  });

  const act = useMutation({
    mutationFn: (action: TechDebtAction) => client.github.techDebtAction(project.id, action),
    onSuccess: (next) => queryClient.setQueryData(viewKey, next),
    onError: (error) =>
      toast.error("Couldn't update the finding", { description: message(error) }),
  });

  const run = (finding: TechDebtFinding, action: FindingAction) => {
    if (action.action === "dismiss") {
      setDismissing(finding);
      setReason("");
      return;
    }
    act.mutate({ ...action, finding } as TechDebtAction);
  };

  const data = view.data;
  if (view.isPending) {
    return (
      <div role="status" aria-label="Loading tech debt" aria-busy className="space-y-3">
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }
  if (view.isError || !data) {
    return (
      <div role="alert" className="rounded-xl border border-border bg-card p-4">
        <p className="text-sm font-medium">Couldn't load tech debt</p>
        <p className="mt-1 text-2xs text-muted-foreground">
          {view.isError ? message(view.error) : "The server returned no view"}
        </p>
        <Button variant="outline" size="xs" className="mt-2" onClick={() => void view.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="tech-debt-panel">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
        <ListChecks className="size-4 text-foreground" />
        <span className="text-[13px] font-medium text-foreground">Tech debt</span>
        {data.repo && <span>{data.repo}</span>}
        <span>
          {data.sync.lastSyncAt
            ? `GitHub synced ${ago(data.sync.lastSyncAt)}`
            : project.kind === "github"
              ? "GitHub not synced yet"
              : "Local-only project"}
        </span>
        {data.sync.lastError && (
          <span className="inline-flex items-center gap-1 text-status-failed">
            <AlertTriangle className="size-3" /> {data.sync.lastError}
          </span>
        )}
      </div>

      <Counts view={data} />

      {data.labelCounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <SectionLabel>Open issues by label</SectionLabel>
          {data.labelCounts.map((l) => (
            <span
              key={l.label}
              className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-3xs"
            >
              {l.label} <span className="tabular-nums text-muted-foreground">{l.count}</span>
            </span>
          ))}
        </div>
      )}

      <section className="space-y-2">
        <SectionLabel>Import findings</SectionLabel>
        <p className="max-w-2xl text-2xs text-muted-foreground">
          An issue whose checklist has LOW review lines (<code>LOW: path/file.ts:12 what</code>,
          optionally with <code>receipt</code>, <code>date</code> or <code>pr</code>). The issue is
          read from the synced GitHub data; importing it again adds only new lines.
        </p>
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const ref = issueRef.trim();
            if (ref) importDebt.mutate(ref);
          }}
        >
          <input
            aria-label="Issue to import"
            value={issueRef}
            onChange={(e) => setIssueRef(e.target.value)}
            placeholder={data.repo ? `#123 or ${data.repo}#123` : "owner/repo#123"}
            className="h-8 w-72 rounded-lg border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground"
            data-testid="tech-debt-issue-input"
          />
          <Button size="xs" type="submit" disabled={importDebt.isPending || !issueRef.trim()}>
            {importDebt.isPending ? "Importing…" : "Import"}
          </Button>
        </form>
      </section>

      <section className="space-y-2">
        <div className="flex items-center gap-2">
          <SectionLabel>Findings</SectionLabel>
          <span className="text-3xs text-muted-foreground">
            {data.counts.findingsOpen} open · {data.counts.findingsFixed} fixed ·{" "}
            {data.counts.findingsDismissed} dismissed
          </span>
        </div>
        {data.findings.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            No imported findings yet. Import an issue above.
          </p>
        ) : (
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {data.findings.map((finding) => (
              <FindingRow
                key={key(finding)}
                finding={finding}
                busy={act.isPending}
                onAction={(action) => run(finding, action)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <SectionLabel>Open issues · oldest first</SectionLabel>
        {data.issues.length === 0 ? (
          <p className="text-xs text-muted-foreground">No open issues.</p>
        ) : (
          <IssueRow view={data} />
        )}
      </section>

      <section className="space-y-2">
        <SectionLabel>Open pull requests · oldest first</SectionLabel>
        {data.prs.length === 0 ? (
          <p className="text-xs text-muted-foreground">No open pull requests.</p>
        ) : (
          <PrRow view={data} />
        )}
      </section>

      <Dialog open={dismissing !== null} onOpenChange={(open) => !open && setDismissing(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Dismiss finding</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">{dismissing?.text}</p>
          <input
            aria-label="Reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is this not worth fixing?"
            className="h-8 w-full rounded-lg border border-border bg-card px-2 text-xs"
            data-testid="tech-debt-dismiss-reason"
          />
          <div className="flex justify-end gap-1.5">
            <Button size="xs" variant="ghost" onClick={() => setDismissing(null)}>
              Cancel
            </Button>
            <Button
              size="xs"
              disabled={!reason.trim() || act.isPending}
              onClick={() => {
                if (!dismissing) return;
                act.mutate(
                  { action: "dismiss", finding: dismissing, reason: reason.trim() },
                  { onSuccess: () => setDismissing(null) },
                );
              }}
            >
              Dismiss
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
