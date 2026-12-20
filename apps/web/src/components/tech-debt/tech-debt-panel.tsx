import type { Project, TechDebtFinding, TechDebtSignals } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CircleDot, Import } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SectionLabel } from "@/components/common/bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { ago } from "@/lib/format";
import { platform } from "@/lib/platform";
import { cn } from "@/lib/utils";

const AGE_LABELS: Record<TechDebtSignals["issues"]["aging"][number]["bucket"], string> = {
  week: "under a week",
  month: "1–4 weeks",
  quarter: "1–3 months",
  older: "over 3 months",
};

const SEVERITY_TONE: Record<TechDebtFinding["severity"], string> = {
  low: "border-border text-muted-foreground",
  medium: "border-status-waiting/40 text-status-waiting",
  high: "border-status-failed/40 text-status-failed",
};

const STATE_TONE: Record<TechDebtFinding["state"], string> = {
  open: "bg-accent text-foreground",
  fixed: "text-status-done",
  dismissed: "text-muted-foreground",
};

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: number;
  hint?: string;
  tone?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-card px-3 py-2.5">
      <p className="text-3xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("text-lg font-semibold tabular-nums", tone)}>{value}</p>
      {hint && <p className="text-3xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function FindingRow({
  finding,
  busy,
  onState,
}: {
  finding: TechDebtFinding;
  busy: boolean;
  onState: (state: TechDebtFinding["state"]) => void;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-2" data-testid="tech-debt-finding">
      <span
        className={cn(
          "mt-0.5 rounded-full border px-1.5 py-px text-3xs uppercase",
          SEVERITY_TONE[finding.severity],
        )}
      >
        {finding.severity}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px]">{finding.title}</p>
        <p className="truncate text-3xs text-muted-foreground">
          {finding.path && (
            <span className="font-mono">
              {finding.path}
              {finding.line ? `:${finding.line}` : ""}
            </span>
          )}
          {finding.path && " · "}
          {finding.issueNumber ? `#${finding.issueNumber} · ` : ""}
          {ago(finding.updatedAt)}
        </p>
      </div>
      <span
        className={cn("rounded-full px-1.5 py-px text-3xs capitalize", STATE_TONE[finding.state])}
      >
        {finding.state}
      </span>
      {finding.state === "open" ? (
        <>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => onState("fixed")}>
            Fixed
          </Button>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => onState("dismissed")}>
            Dismiss
          </Button>
        </>
      ) : (
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => onState("open")}>
          Reopen
        </Button>
      )}
    </div>
  );
}

/**
 * Project tech debt tab (#201): open issues by label and age, stale PRs and red CI from the
 * synced GitHub projections, and a ledger of findings imported idempotently from an issue
 * checklist.
 */
export function TechDebtPanel({ project }: { project: Project }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [issueNumber, setIssueNumber] = useState("");
  const isGithub = project.kind === "github";
  const view = useQuery({
    queryKey: ["tech-debt", project.id],
    queryFn: () => client.github.techDebt(project.id),
  });
  const invalidate = () =>
    void queryClient.invalidateQueries({ queryKey: ["tech-debt", project.id] });
  const importIssue = useMutation({
    mutationFn: (number: number) => client.github.importTechDebt(project.id, number),
    onSuccess: (result) => {
      toast.success(
        result.created > 0
          ? `Imported ${result.created} finding${result.created === 1 ? "" : "s"}`
          : "Nothing new to import",
        {
          description:
            result.existing > 0
              ? `${result.existing} already in the ledger${result.ignored > 0 ? `, ${result.ignored} line${result.ignored === 1 ? "" : "s"} not a finding` : ""}.`
              : result.ignored > 0
                ? `${result.ignored} checklist line${result.ignored === 1 ? "" : "s"} not a finding.`
                : undefined,
        },
      );
      setIssueNumber("");
      invalidate();
    },
    onError: (error) => toast.error("Import failed", { description: error.message }),
  });
  const setState = useMutation({
    mutationFn: (v: { finding: TechDebtFinding; state: TechDebtFinding["state"] }) =>
      client.github.setTechDebtFindingState(project.id, {
        source: v.finding.source,
        externalId: v.finding.externalId,
        state: v.state,
      }),
    onSuccess: invalidate,
    onError: (error) => toast.error("Could not update the finding", { description: error.message }),
  });

  if (view.isLoading) return <Skeleton className="h-48 rounded-xl" />;
  if (view.isError) return <p className="text-xs text-status-failed">{view.error.message}</p>;
  const data = view.data;
  if (!data) return null;
  const { signals } = data;
  const forge = project.kind === "github" || project.kind === "bitbucket";

  return (
    <div className="space-y-6" data-testid="tech-debt-panel">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat
          label="Open issues"
          value={signals.issues.open}
          hint={signals.issues.unlabeled > 0 ? `${signals.issues.unlabeled} unlabeled` : undefined}
        />
        <Stat
          label="Stale PRs"
          value={signals.prs.stale}
          hint={`no update in ${signals.staleAfterDays} days`}
          tone={signals.prs.stale > 0 ? "text-status-waiting" : undefined}
        />
        <Stat
          label="Red CI"
          value={signals.prs.failingChecks}
          hint="open PRs with failing checks"
          tone={signals.prs.failingChecks > 0 ? "text-status-failed" : undefined}
        />
        <Stat label="Open findings" value={data.counts.open} hint={`${data.counts.fixed} fixed`} />
      </div>
      {!forge && (
        <p className="text-xs text-muted-foreground">
          Local-only project: no GitHub issues or pull requests to aggregate. Findings can join the
          ledger from tools later.
        </p>
      )}
      {signals.prs.attention.length > 0 && (
        <section>
          <SectionLabel className="mb-2">PRs needing attention</SectionLabel>
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {signals.prs.attention.map((pr) => (
              <button
                key={pr.number}
                type="button"
                onClick={() => platform.openExternal(pr.url)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/40"
              >
                <span className="text-[13px] text-muted-foreground">#{pr.number}</span>
                <span className="min-w-0 flex-1 truncate text-[13px]">{pr.title}</span>
                {pr.failingChecks && (
                  <span className="rounded-full border border-status-failed/40 px-1.5 py-px text-3xs text-status-failed">
                    red CI
                  </span>
                )}
                {pr.stale && (
                  <span className="rounded-full border border-status-waiting/40 px-1.5 py-px text-3xs text-status-waiting">
                    stale
                  </span>
                )}
                <span className="text-3xs text-muted-foreground">{ago(pr.updatedAt)}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {signals.issues.byLabel.length > 0 && (
        <section>
          <SectionLabel className="mb-2">Open issues by label</SectionLabel>
          <div className="flex flex-wrap gap-1.5">
            {signals.issues.byLabel.map((row) => (
              <span
                key={row.label}
                className="rounded-full bg-muted px-2 py-0.5 text-3xs text-muted-foreground"
              >
                {row.label} · {row.count}
              </span>
            ))}
          </div>
        </section>
      )}
      {signals.issues.open > 0 && (
        <section>
          <SectionLabel className="mb-2">Open issue age</SectionLabel>
          <div className="flex flex-wrap gap-1.5 text-3xs text-muted-foreground">
            {signals.issues.aging.map((row) => (
              <span key={row.bucket} className="rounded-full border border-border px-2 py-0.5">
                {AGE_LABELS[row.bucket]} · {row.count}
              </span>
            ))}
          </div>
        </section>
      )}
      <section>
        <div className="mb-2 flex items-center gap-2">
          <SectionLabel>Findings · {data.findings.length}</SectionLabel>
          {data.counts.dismissed > 0 && (
            <span className="text-3xs text-muted-foreground">
              {data.counts.dismissed} dismissed
            </span>
          )}
        </div>
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {data.findings.length > 0 ? (
            data.findings.map((finding) => (
              <FindingRow
                key={`${finding.source}:${finding.externalId}`}
                finding={finding}
                busy={setState.isPending}
                onState={(state) => setState.mutate({ finding, state })}
              />
            ))
          ) : (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              No findings yet. Import an issue checklist below.
            </p>
          )}
        </div>
      </section>
      {isGithub ? (
        <section>
          <SectionLabel className="mb-2">Import an issue checklist</SectionLabel>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const number = Number(issueNumber);
              if (Number.isInteger(number) && number > 0) importIssue.mutate(number);
            }}
          >
            <Input
              value={issueNumber}
              onChange={(e) => setIssueNumber(e.target.value)}
              inputMode="numeric"
              placeholder="Issue number"
              aria-label="Issue number"
              className="h-8 w-32"
            />
            <Button
              size="sm"
              type="submit"
              disabled={importIssue.isPending || !/^[1-9]\d*$/.test(issueNumber)}
            >
              <Import /> Import
            </Button>
          </form>
          <p className="mt-2 text-3xs text-muted-foreground">
            Reads <span className="font-mono">- [ ] LOW: file.ts:12 what is wrong</span> lines from
            the issue body already synced here — no GitHub call. Importing again never duplicates a
            finding.
          </p>
        </section>
      ) : (
        <p className="text-3xs text-muted-foreground">
          Checklist import reads GitHub issues; this project is not on GitHub.
        </p>
      )}
      {data.repo && (
        <p className="text-3xs text-muted-foreground">
          <AlertTriangle className="mr-1 inline size-3" />
          Signals come from the last sync of {data.repo} and go stale with it.
        </p>
      )}
      {data.findings.some((f) => f.state === "open") && (
        <p className="text-3xs text-muted-foreground">
          <CircleDot className="mr-1 inline size-3" />
          Marking a finding fixed or dismissed is local to CodeDen; this slice does not tick the
          issue checkbox.
        </p>
      )}
    </div>
  );
}
