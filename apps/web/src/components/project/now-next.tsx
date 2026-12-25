import type { WorkSummary } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { Bot, User, Workflow } from "lucide-react";
import { SectionLabel } from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { ageShort } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NextRuns } from "./next-runs";

const starterIcon = { user: User, orchestrator: Bot, pm: Bot, automation: Workflow, agent: Bot };
const starterLabel = {
  user: "you",
  orchestrator: "orchestrator",
  pm: "PM",
  automation: "automation",
  agent: "another agent",
};

/** Body text while the work has not reported progress yet. */
function idleText(status: string): string {
  if (status === "queued") return "Queued behind running work";
  if (status === "waiting") return "Waiting for your answer in the inbox";
  if (status === "starting" || status === "created") return "Starting…";
  return "Working…";
}

function NowCard({ work, title }: { work: WorkSummary; title?: string | null }) {
  const Icon = starterIcon[work.startedBy.kind];
  const waiting = work.status === "waiting";
  const queued = work.status === "queued";
  const body = (
    <>
      <div className="flex items-center gap-2">
        <StatusDot tone={waiting ? "waiting" : queued ? "idle" : "running"} />
        <span className="truncate text-[13px] font-medium">{title ?? work.purpose}</span>
      </div>
      <p className="line-clamp-2 min-h-8 text-2xs leading-4 text-muted-foreground">
        {work.progress?.text ?? idleText(work.status)}
      </p>
      <div className="flex items-center gap-1.5 text-3xs text-muted-foreground/80">
        <Icon className="size-3" aria-label={`Started by ${starterLabel[work.startedBy.kind]}`} />
        <code className="truncate font-mono" title="Work key">
          {work.workKey}
        </code>
        <span
          className={cn("ml-auto shrink-0", waiting && "font-medium text-status-waiting")}
          title={`Started ${new Date(work.startedAt).toLocaleString()}`}
        >
          {waiting ? "Waiting on you" : queued ? "Queued" : ageShort(work.startedAt)}
        </span>
      </div>
    </>
  );
  const cls =
    "group flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2.5 transition-colors hover:border-primary/30";
  if (!work.sessionId)
    return (
      <div className={cls} data-testid="now-card">
        {body}
      </div>
    );
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: work.sessionId }}
      className={cls}
      data-testid="now-card"
    >
      {body}
    </Link>
  );
}

/**
 * Now / Next (§8.4): running and queued work in the project (work key, purpose, progress, age)
 * and the upcoming scheduled runs.
 */
export function NowNext({
  work,
  projectId,
  titleOf,
  next = true,
}: {
  work: WorkSummary[];
  projectId: string;
  /** Session titles from the live snapshot, when known. */
  titleOf?: (sessionId: string | null) => string | null;
  /** The scheduled runs beside the work; off where the page already shows them. */
  next?: boolean;
}) {
  const running = work.filter((w) => w.status !== "queued").length;
  return (
    <section
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] gap-4",
        next && "lg:grid-cols-[minmax(0,1fr)_300px]",
      )}
      data-testid="now-next"
    >
      <div className="min-w-0">
        <SectionLabel className="mb-2 flex items-center gap-2">
          Now{" "}
          <span className="rounded-full bg-status-running/15 px-1.5 text-status-running tabular-nums">
            {running}
          </span>
          {work.length > running && (
            <span className="font-normal normal-case tracking-normal">
              · {work.length - running} queued
            </span>
          )}
        </SectionLabel>
        {work.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
            Nothing running right now.
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
            {work.map((w) => (
              <NowCard key={w.id} work={w} title={titleOf?.(w.sessionId)} />
            ))}
          </div>
        )}
      </div>
      {next && (
        <div>
          <SectionLabel className="mb-2">Next</SectionLabel>
          <NextRuns projectId={projectId} limit={5} />
        </div>
      )}
    </section>
  );
}
