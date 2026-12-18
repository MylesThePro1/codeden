import type { FactoryOverviewEntry } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { Factory } from "lucide-react";
import { LOOP_LABEL, MODE_LABEL } from "@/components/factory/meta";
import { useFactoryOverview } from "@/lib/factory";
import { ago, compact, plural, type Tone, usd } from "@/lib/format";
import { cn } from "@/lib/utils";

const TONE: Record<Tone, string> = {
  running: "bg-status-running/12 text-status-running",
  waiting: "bg-status-waiting/12 text-status-waiting",
  failed: "bg-status-failed/12 text-status-failed",
  done: "bg-muted text-muted-foreground",
  idle: "bg-muted text-muted-foreground",
};

function Chip({ tone, children }: { tone: Tone; children: string }) {
  return (
    <span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-3xs font-medium", TONE[tone])}>
      {children}
    </span>
  );
}

/** What today cost against the project's budget, as the factory panel counts it. */
function spendText(f: FactoryOverviewEntry): string {
  if (f.budget.usd !== undefined) return `${usd(f.spendToday.usd)} of ${usd(f.budget.usd)}`;
  if (f.budget.tokens !== undefined)
    return `${compact(f.spendToday.tokens)} of ${compact(f.budget.tokens)} tokens`;
  return `${compact(f.spendToday.tokens)} tokens`;
}

function Floor({ f }: { f: FactoryOverviewEntry }) {
  const loop = LOOP_LABEL[f.loopState];
  const others = Math.max(0, f.activeSessions - f.factorySessions);
  return (
    <Link
      to="/projects/$projectId/factory/view"
      params={{ projectId: f.projectId }}
      className="flex flex-col gap-1 border-b border-border/60 px-3 py-2.5 transition-colors last:border-b-0 hover:bg-card"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Factory className="size-3.5 shrink-0 text-primary/80" />
        <span className="text-xs font-semibold">{f.name}</span>
        <span className="text-2xs text-muted-foreground">{MODE_LABEL[f.mode]}</span>
        <Chip tone={loop.tone}>{loop.label}</Chip>
        {f.killSwitch && <Chip tone="failed">Switch on</Chip>}
        {f.holding && <Chip tone="waiting">Finishing open work</Chip>}
        {f.scoutPhase && f.scoutPhase !== "idle" && (
          <Chip tone="running">{`Scout ${f.scoutPhase}`}</Chip>
        )}
        <span className="ml-auto text-2xs text-muted-foreground tabular-nums">
          {f.lastTickAt ? `checked ${ago(f.lastTickAt)}` : "not checked yet"}
        </span>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
        <span>{plural(f.backlog, "item")} waiting</span>
        <span>{f.inProgress} in progress</span>
        <span>
          agents {f.factorySessions}/{f.agentLimit}
          {others > 0 ? ` +${others} other` : ""}
        </span>
        <span>
          PRs {f.openPrs}/{f.prLimit}
        </span>
        <span>{plural(f.mergesToday, "merge")} today</span>
        <span>today {spendText(f)}</span>
      </div>
      {f.pausedReason && <div className="text-2xs text-status-waiting">{f.pausedReason}</div>}
      {f.resumeAfterRestart && (
        <div className="text-2xs text-muted-foreground">
          Resumes by itself when CodeDen next starts.
        </div>
      )}
    </Link>
  );
}

/**
 * The Giga-Factory floor (upstream #573, fork #190): every software and dark factory as one row -
 * its loop state, agents at work, queue, PRs and today's spend - with a link to its own Factory
 * view. Read-only: managing them in bulk (the factory manager) is a later phase.
 */
export function FactoryFloor() {
  const query = useFactoryOverview();
  const data = query.data;
  const factories = data?.factories ?? [];
  const agents = factories.reduce((n, f) => n + f.factorySessions, 0);
  const waiting = factories.reduce((n, f) => n + f.backlog, 0);
  return (
    <section aria-label="Factories" className="space-y-3 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold tracking-tight">Factories</h2>
        <span className="text-2xs text-muted-foreground">
          {data
            ? factories.length === 0
              ? "No factory projects"
              : `${plural(factories.length, "factory", "factories")} · ${plural(agents, "agent")} at work · ${plural(waiting, "item")} waiting`
            : "Every software and dark factory, on one floor"}
        </span>
      </div>
      {query.isError && (
        <p role="alert" className="text-xs text-destructive">
          The factories could not be loaded. {query.error.message}
        </p>
      )}
      {data && factories.length === 0 && (
        <p className="rounded-xl border border-border bg-card/40 px-3 py-2 text-xs text-muted-foreground">
          No factory projects yet. Switch a project to Software factory or Dark factory to see it
          here.
        </p>
      )}
      {factories.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border bg-card/40">
          {data?.globalKillSwitch && (
            <p className="border-b border-border/60 bg-status-failed/[0.06] px-3 py-2 text-2xs text-status-failed">
              The global kill switch is on: every factory is stopped.
            </p>
          )}
          {factories.map((f) => (
            <Floor key={f.projectId} f={f} />
          ))}
        </div>
      )}
    </section>
  );
}
