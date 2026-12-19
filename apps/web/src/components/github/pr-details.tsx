import {
  type GithubPrDetails,
  MERGE_FIX_STEP_LABELS,
  type MergeFixRun,
  mergeFixIsActive,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ExternalLink, GitMerge, MessageSquare, RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Markdown } from "@/components/thread/markdown";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { ago, duration } from "@/lib/format";
import { checkElapsedMs, checksBreakdown, slowestCheck } from "@/lib/github-checks";
import { platform } from "@/lib/platform";
import { useSession } from "@/lib/queries";
import { cn } from "@/lib/utils";
import {
  CheckIcon,
  CheckLabel,
  ChecksBadge,
  PrStateBadge,
  ReviewDecisionBadge,
} from "./github-bits";
import { PrFiles, PrFilesToggle, useOpenFiles } from "./pr-files";

function Section({
  title,
  action,
  children,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="flex min-h-5 items-center gap-2">
        <h3 className="flex-1 text-2xs font-medium tracking-wider text-muted-foreground uppercase">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** "12s" / "1 min 5s" elapsed since `from`, from the run's own timestamps. */
function elapsedSince(from: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(from)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)} min ${seconds % 60}s`;
}

/** Why a finished run says the PR is still conflicting (the failing check named when there is one). */
function terminalLabel(run: MergeFixRun): string {
  switch (run.reason) {
    case "protected":
      return "Still conflicting — protected area";
    case "checks_red":
      return `Still conflicting — checks failed${run.failingCheck ? ` (${run.failingCheck})` : ""}`;
    case "branch_in_use":
      return "Still conflicting — branch in use";
    case "merge_refused":
      return "Still conflicting — merge refused";
    case "pr_closed":
      return "Pull request closed";
    case "detection_failed":
      return "Still conflicting — could not verify conflicts";
    case "fixer_failed":
      return "Still conflicting — the fixer failed";
    case "aborted":
      return "Still conflicting — the fixer aborted";
    default:
      return "Still conflicting";
  }
}

/**
 * Live/terminal merge-fix state (#130), all from the run persisted on the server: step and
 * elapsed while fixing, conflicted/protected files by name, and a Retry on terminal states.
 */
function MergeFixStatus({ pr }: { pr: GithubPrDetails }) {
  const run = pr.mergeFix;
  const [now, setNow] = useState(() => Date.now());
  const active = run ? mergeFixIsActive(run) : false;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const client = useClient();
  const queryClient = useQueryClient();
  const retry = useMutation({
    // No sha pin: the server re-reads the PR and pins the current head when it retries.
    mutationFn: () => client.github.merge(pr.id, { method: "squash" }),
    onSuccess: (r) => {
      if (r.mergeFix) {
        toast.info(`Fixing conflicts of #${pr.number}`, {
          description: `Round ${r.mergeFix.attempts} of ${r.mergeFix.maxRounds}.`,
        });
      } else if (r.merged) toast.success(`Merged #${pr.number}`);
      else toast.error("GitHub did not merge the pull request");
      void queryClient.invalidateQueries({ queryKey: ["github"] });
    },
    onError: (e) => toast.error("Couldn't merge", { description: e.message }),
  });
  if (!run) return null;
  const showRetry = pr.state === "open" && !active;
  return (
    <div
      className="w-full space-y-1 rounded-lg border border-border px-3 py-2 text-xs"
      data-testid="merge-fix-status"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">
          {run.state === "merged"
            ? "Merged"
            : run.state === "aborted"
              ? `Fixer stopped — ${run.reasonDetail ?? "aborted"}`
              : active
                ? `Fixing conflicts — ${MERGE_FIX_STEP_LABELS[run.step]}`
                : terminalLabel(run)}
        </span>
        {active && (
          <span className="text-muted-foreground">{elapsedSince(run.startedAt, now)}</span>
        )}
        <span className="text-muted-foreground">
          Round {run.attempts} of {run.maxRounds}
        </span>
        {run.forcePushed && run.state !== "merged" && (
          <span className="text-status-failed">Force-pushed (rebased)</span>
        )}
        {run.forcePushed && run.state === "merged" && (
          <span className="text-muted-foreground">Force-pushed (rebased)</span>
        )}
        {run.sessionId && <LinkedSession sessionId={run.sessionId} />}
        {!run.sessionId && run.blockedBySessionId && (
          <span className="inline-flex items-center gap-1">
            Waiting on <LinkedSession sessionId={run.blockedBySessionId} />
          </span>
        )}
        {showRetry && (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto h-6 px-2 text-2xs"
            onClick={() => retry.mutate()}
            disabled={retry.isPending}
          >
            <RotateCcw /> {retry.isPending ? "Starting…" : "Retry"}
          </Button>
        )}
      </div>
      {run.conflictedPaths.length > 0 && (
        <p className="text-muted-foreground">
          Conflicts: <span className="font-mono text-3xs">{run.conflictedPaths.join(", ")}</span>
        </p>
      )}
      {run.protectedStop && (
        <p className="text-status-failed">
          Protected:{" "}
          <span className="font-mono text-3xs">{run.protectedStop.paths.join(", ")}</span>
        </p>
      )}
      {(run.reasonDetail || run.reason) && !run.protectedStop && run.state !== "fixing" && (
        <p className="text-muted-foreground">{run.reasonDetail}</p>
      )}
    </div>
  );
}

/**
 * Merge (squash) when the PR is open and checks did not fail. A conflicting PR's click starts
 * its merge-fixer instead (#130); while a run is live the click is already recorded (no-op).
 */
function MergeButton({ pr }: { pr: GithubPrDetails }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const merge = useMutation({
    mutationFn: () =>
      client.github.merge(pr.id, { method: "squash", sha: pr.headSha ?? undefined }),
    onSuccess: (r) => {
      if (r.mergeFix) {
        toast.info(`Fixing conflicts of #${pr.number}`, {
          description: `Round ${r.mergeFix.attempts} of ${r.mergeFix.maxRounds} — CodeDen merges when checks pass.`,
        });
      } else if (r.merged) toast.success(`Merged #${pr.number}`);
      else toast.error("GitHub did not merge the pull request");
      void queryClient.invalidateQueries({ queryKey: ["github"] });
    },
    onError: (e) => toast.error("Couldn't merge", { description: e.message }),
  });
  if (pr.state !== "open") return null;
  const conflicting = pr.mergeable === "conflicting";
  const live = pr.mergeFix ? mergeFixIsActive(pr.mergeFix) : false;
  const blocked =
    live || (!conflicting && (pr.checks.state === "failure" || pr.checks.state === "pending"));
  const why = live
    ? "A fixer session is already fixing this pull request's conflicts"
    : conflicting
      ? "Has merge conflicts — clicking starts a fixer session, then merges when checks pass"
      : pr.checks.state === "failure"
        ? "Checks failed"
        : pr.checks.state === "pending"
          ? "Checks are still running"
          : "Squash and merge";
  return (
    <Button
      size="sm"
      onClick={() => merge.mutate()}
      disabled={blocked || merge.isPending}
      title={why}
    >
      <GitMerge />{" "}
      {merge.isPending
        ? "Merging…"
        : live
          ? `Fixing conflicts (${MERGE_FIX_STEP_LABELS[pr.mergeFix?.step ?? "fetching"]})`
          : "Squash and merge"}
    </Button>
  );
}

function LinkedSession({ sessionId }: { sessionId: string }) {
  const session = useSession(sessionId);
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId }}
      className="inline-flex items-center gap-1 text-2xs text-primary hover:underline"
    >
      Session: {session?.title ?? session?.purpose ?? sessionId.slice(0, 8)}
      <ArrowUpRight className="size-3" />
    </Link>
  );
}

/**
 * Live PR details (§9): state, checks, reviews, files changed (each with its diff), linked
 * session and merge.
 */
export function PrDetailsView({
  prId,
  showSession = true,
}: {
  prId: string;
  showSession?: boolean;
}) {
  const client = useClient();
  const files = useOpenFiles();
  const {
    data: pr,
    error,
    isLoading,
  } = useQuery({
    queryKey: ["github", "pr", prId],
    queryFn: () => client.github.pr(prId),
    refetchInterval: 30_000,
  });
  if (isLoading)
    return (
      <div className="space-y-2">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-24" />
      </div>
    );
  if (error || !pr)
    return <p className="text-xs text-status-failed">{error?.message ?? "PR not found"}</p>;

  const now = Date.now();
  const breakdown = checksBreakdown(pr.checks.checks);
  const slowest = slowestCheck(pr.checks.checks, now);
  const timingParts: string[] = [];
  if (breakdown.running) timingParts.push(`${breakdown.running} running`);
  if (breakdown.queued) timingParts.push(`${breakdown.queued} queued`);
  if (pr.checks.passed) timingParts.push(`${pr.checks.passed} passed`);
  if (pr.checks.failed) timingParts.push(`${pr.checks.failed} failed`);

  return (
    <div className="space-y-5" data-testid="pr-details">
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => platform.openExternal(pr.url)}
          className="group flex w-full items-start gap-2 text-left"
        >
          <span className="flex-1 text-[14px] font-medium group-hover:underline">
            {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
          </span>
          <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        </button>
        <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
          <PrStateBadge state={pr.state} />
          <ChecksBadge checks={pr.checks} />
          <ReviewDecisionBadge decision={pr.reviewDecision} />
          <span className="text-diff-add">+{pr.additions}</span>
          <span className="text-diff-del">−{pr.deletions}</span>
          <code className="truncate font-mono text-3xs">
            {pr.headBranch} → {pr.baseBranch}
          </code>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MergeButton pr={pr} />
          {pr.mergeable === "conflicting" && (
            <span className="text-2xs text-status-failed">Merge conflicts</span>
          )}
          {showSession && pr.sessionId && <LinkedSession sessionId={pr.sessionId} />}
          {pr.linkedIssues.length > 0 && (
            <span className="text-2xs text-muted-foreground">
              Closes {pr.linkedIssues.map((n) => `#${n}`).join(", ")}
            </span>
          )}
        </div>
        <MergeFixStatus pr={pr} />
      </div>

      <Section title={`Checks · ${pr.checks.total}`}>
        {pr.checks.total === 0 ? (
          <p className="text-xs text-muted-foreground">No checks on the head commit.</p>
        ) : (
          <>
            {(timingParts.length > 0 || slowest) && (
              <p className="text-2xs text-muted-foreground" data-testid="pr-checks-timing">
                {timingParts.join(" · ")}
                {slowest && (
                  <>
                    {timingParts.length > 0 && " · "}
                    <span className="font-medium text-foreground">
                      {slowest.active ? "Longest running" : "Slowest"}: {slowest.check.name} ·{" "}
                      {duration(slowest.elapsedMs)}
                    </span>
                  </>
                )}
              </p>
            )}
            <div className="divide-y divide-border rounded-lg border border-border">
              {pr.checks.checks.map((c) => {
                const elapsed = checkElapsedMs(c, now);
                const isSlowest = slowest?.check === c;
                return (
                  <button
                    key={c.name}
                    type="button"
                    disabled={!c.url}
                    onClick={() => c.url && platform.openExternal(c.url)}
                    title={
                      elapsed !== null
                        ? `${duration(elapsed)}${
                            isSlowest
                              ? slowest?.active
                                ? " — longest-running check"
                                : " — slowest check"
                              : ""
                          }`
                        : undefined
                    }
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] enabled:hover:bg-accent/40"
                  >
                    <CheckIcon status={c.status} conclusion={c.conclusion} />
                    <span className="flex-1 truncate font-mono text-[12px]">{c.name}</span>
                    {elapsed !== null && (
                      <span
                        className={cn(
                          "text-2xs whitespace-nowrap tabular-nums",
                          isSlowest ? "font-medium text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {duration(elapsed)}
                      </span>
                    )}
                    <CheckLabel status={c.status} conclusion={c.conclusion} />
                  </button>
                );
              })}
            </div>
          </>
        )}
      </Section>

      <Section title={`Reviews · ${pr.reviews.length}`}>
        {pr.reviews.length === 0 ? (
          <p className="text-xs text-muted-foreground">No reviews yet.</p>
        ) : (
          <div className="space-y-2">
            {pr.reviews.map((r) => (
              <div key={r.id} className="rounded-lg border border-border px-3 py-2">
                <div className="flex items-center gap-2 text-2xs">
                  <MessageSquare className="size-3 text-muted-foreground" />
                  <span className="font-medium">{r.author ?? "someone"}</span>
                  <span
                    className={cn(
                      "text-muted-foreground",
                      r.state === "approved" && "text-status-done",
                      r.state === "changes_requested" && "text-status-failed",
                    )}
                  >
                    {r.state.replace("_", " ")}
                  </span>
                  {r.submittedAt && (
                    <span className="ml-auto text-muted-foreground">{ago(r.submittedAt)}</span>
                  )}
                </div>
                {r.body && <p className="mt-1 text-xs text-muted-foreground">{r.body}</p>}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title={`Files changed · ${pr.changedFiles}`}
        action={<PrFilesToggle pr={pr} open={files.open} onChange={files.setOpen} />}
      >
        <PrFiles pr={pr} open={files.open} onToggle={files.toggle} />
      </Section>

      {pr.body.trim() && (
        <Section title="Description">
          <Markdown className="text-[13px]">{pr.body}</Markdown>
        </Section>
      )}
    </div>
  );
}
