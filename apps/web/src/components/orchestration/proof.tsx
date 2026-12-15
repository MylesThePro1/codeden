import {
  type FactoryProofEntry,
  type FactoryScreenshots,
  type ProofDelivery,
  proofCheckGroups,
  proofScreenshotsFor,
} from "@codeden/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Camera, CircleDashed, ExternalLink, GitPullRequest } from "lucide-react";
import { CheckPill } from "@/components/factory/factory-columns";
import { CHECK_LABEL, STAGE_LABEL } from "@/components/factory/meta";
import { useClient } from "@/lib/api";
import { ageShort } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Control page proof (#18, #30): finished factory work across projects with the evidence on
 * record — its merged-vs-live state, its merge checks (passed, failed, and the checks that
 * were skipped or never recorded, named as not checked), and its captured screenshots.
 * Nothing here captures evidence: checks link to the item page that shows them, screenshots
 * to the stored captures. Merged and live are distinct labels: only work whose CI on the
 * default branch passed after the merge reads as live.
 */
const DELIVERY_LABEL: Record<ProofDelivery, { label: string; cls: string }> = {
  live: { label: "Live", cls: "border-status-done/30 bg-status-done/10 text-status-done" },
  merged_waiting_main_ci: {
    label: "Merged — not live yet",
    cls: "border-status-running/30 bg-status-running/10 text-status-running",
  },
  merged_live_unchecked: {
    label: "Merged — live not checked",
    cls: "border-status-waiting/30 bg-status-waiting/10 text-status-waiting",
  },
  merged_main_red: {
    label: "Merged — main still red",
    cls: "border-status-failed/30 bg-status-failed/10 text-status-failed",
  },
  reverted: {
    label: "Reverted",
    cls: "border-status-failed/30 bg-status-failed/10 text-status-failed",
  },
  not_merged: {
    label: "Not merged",
    cls: "border-border text-muted-foreground",
  },
};

function ProofEntryCard({
  entry,
  shotByProject,
}: {
  entry: FactoryProofEntry;
  shotByProject: Map<string, readonly FactoryScreenshots[number][]>;
}) {
  const client = useClient();
  const groups = proofCheckGroups(entry);
  const delivery =
    entry.delivery === "not_merged"
      ? { label: STAGE_LABEL[entry.stage].label, cls: DELIVERY_LABEL.not_merged.cls }
      : DELIVERY_LABEL[entry.delivery];
  const shots = proofScreenshotsFor(entry, shotByProject.get(entry.projectId) ?? []);
  const when = entry.finishedAt ?? entry.mergedAt ?? entry.updatedAt;

  return (
    <div
      className="rounded-xl border border-border bg-card/40 px-3 py-2.5"
      data-testid="proof-entry"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Link
          to="/projects/$projectId/factory/$itemId"
          params={{ projectId: entry.projectId, itemId: entry.itemId }}
          className="min-w-0 flex-1 truncate text-[13px] font-medium hover:underline"
          title={entry.title}
        >
          {entry.title}
        </Link>
        <span
          className={cn(
            "inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-3xs font-medium",
            delivery.cls,
          )}
          data-delivery={entry.delivery}
        >
          {delivery.label}
        </span>
      </div>
      <p className="mt-0.5 truncate text-2xs text-muted-foreground">
        {entry.projectName}
        {entry.pr && (
          <>
            {" · "}
            <a
              href={entry.pr.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
            >
              <GitPullRequest className="size-3" />#{entry.pr.number} on GitHub
              <ExternalLink className="size-2.5" />
            </a>
          </>
        )}
        {" · "}
        {ageShort(when)}
        {entry.verdict && ` · review: ${entry.verdict.replace("_", " ")}`}
      </p>

      {(entry.reason || entry.note) && (
        <p className="mt-1 text-xs text-muted-foreground">{entry.reason ?? entry.note}</p>
      )}

      {!entry.pr ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <CircleDashed className="size-3.5 shrink-0" />
          No pull request opened, so no merge checks ran and there is no screenshot evidence for
          this work.
        </p>
      ) : (
        <>
          {groups.passed.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {groups.passed.map((c) => (
                <CheckPill key={c.name} check={c} />
              ))}
            </div>
          )}
          {groups.failed.map((c) => (
            <p key={c.name} className="mt-1 text-xs text-status-failed">
              {CHECK_LABEL[c.name]} failed{c.detail ? `: ${c.detail}` : ""}
            </p>
          ))}
          {entry.checks.length === 0 ? (
            <p className="mt-1.5 text-xs text-muted-foreground" data-testid="proof-not-checked">
              <span className="font-medium text-status-waiting">Not checked:</span> no merge checks
              were recorded for this work.
            </p>
          ) : groups.notChecked.length > 0 ? (
            <div className="mt-1.5" data-testid="proof-not-checked">
              <p className="text-2xs font-medium text-status-waiting">Not checked</p>
              <ul className="mt-0.5 space-y-0.5">
                {groups.notChecked.map((c) => (
                  <li key={c.name} className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground/80">{CHECK_LABEL[c.name]}</span>
                    {" — "}
                    {c.state === "missing"
                      ? "no result recorded"
                      : (c.detail ?? (c.state === "pending" ? "still pending" : "skipped"))}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {shots.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {shots.map((s) => (
                <a
                  key={s.artifactId}
                  href={client.artifactUrl(s.artifactId)}
                  target="_blank"
                  rel="noreferrer"
                  title={s.title}
                  className="block w-24 shrink-0 rounded-lg border border-border p-1 hover:bg-accent/60"
                >
                  <img
                    loading="lazy"
                    alt={s.title}
                    src={client.artifactUrl(s.artifactId)}
                    className="h-14 w-full rounded bg-black/70 object-contain"
                  />
                  <span className="block truncate px-0.5 pt-1 text-2xs text-muted-foreground">
                    {s.title}
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Camera className="size-3.5 shrink-0" />
              No screenshots captured for this work.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Proof on the Control page: finished work and its evidence, newest first. */
export function ProofPanel() {
  const client = useClient();
  const proof = useQuery({
    queryKey: ["factory-proof"],
    queryFn: () => client.factory.proof(),
    // A just-merged entry leaves "not live yet" when CI on the default branch lands.
    refetchInterval: (query) =>
      query.state.data?.entries.some((e) => e.delivery === "merged_waiting_main_ci")
        ? 5_000
        : false,
  });
  const projectIds = [...new Set((proof.data?.entries ?? []).map((e) => e.projectId))].sort();
  const shots = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: ["factory-screenshots", projectId] as const,
      queryFn: () => client.factory.screenshots(projectId),
      staleTime: 60_000,
    })),
  });
  const shotByProject = new Map(
    projectIds.map((projectId, i) => [projectId, shots[i]?.data ?? []]),
  );

  return (
    <section className="mx-auto w-full max-w-3xl space-y-2 px-4 pb-4" data-testid="proof-panel">
      <div>
        <h2 className="text-sm font-medium">Proof</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Finished work with its test results, screenshots where captured, and what was not checked.
          Merged is not live until CI on the default branch passes.
        </p>
      </div>
      {proof.isPending ? (
        <p className="text-xs text-muted-foreground">Loading proof…</p>
      ) : proof.isError ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
          Proof could not be loaded ({proof.error.message}). The checks and screenshots stay on each
          item and pull request.
        </p>
      ) : proof.data.entries.length ? (
        proof.data.entries.map((entry) => (
          <ProofEntryCard
            key={`${entry.projectId}:${entry.itemId}`}
            entry={entry}
            shotByProject={shotByProject}
          />
        ))
      ) : (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
          No finished factory work yet. Once an item merges, fails or is handed to you, its test
          results, screenshots and anything not checked appear here.
        </p>
      )}
    </section>
  );
}
