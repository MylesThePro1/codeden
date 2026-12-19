import type {
  FactoryModelScoreRow,
  FactoryTuning,
  Project,
  ProviderInfo,
  ScorecardAgent,
  ScorecardDays,
} from "@codeden/contracts";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Settings2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Segmented } from "@/components/automations/form-bits";
import { ProviderMark } from "@/components/common/bits";
import { AutonomyDialog } from "@/components/factory/autonomy-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PROVIDER_NAMES } from "@/components/usage/format";
import { useClient } from "@/lib/api";
import { factoryKeys, modeErrorText, useFactoryModelScores } from "@/lib/factory";
import { useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { dropModelPatch, isSmallSample, SMALL_SAMPLE } from "./model-scores";

const WINDOWS: Array<{ id: `${ScorecardDays}`; label: string }> = [
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
];

type Kind = "builder" | "reviewer";

/**
 * Control page "Model scores" (#35): work accepted, sent back and failed per provider and
 * model across every project, builders and reviewers separate, from the same finished items
 * the per-project scorecard counts. The window is selectable and shown; a model with no
 * finished work in it reads as no data, and a row of fewer than `SMALL_SAMPLE` finished items
 * is labelled a small sample. From a row the owner can drop the model from a project's
 * builder or reviewer choices through the existing Agents settings, or open those settings.
 * Fetched only while the section is open, like the scorecard.
 */
export function ModelScoresPanel() {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<ScorecardDays>(30);
  const [settingsProject, setSettingsProject] = useState<Project | null>(null);
  const { data, error } = useFactoryModelScores(days, open);
  const client = useClient();
  const projects = useSnapshotData((s) => s.projects, []);
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const names = (id: string) =>
    providers.find((p) => p.id === id)?.displayName ?? PROVIDER_NAMES[id] ?? id;
  const byId = new Map(projects.map((p) => [p.id, p]));

  const projectIds = [
    ...new Set([
      ...(data?.builders.flatMap((r) => r.projectIds) ?? []),
      ...(data?.reviewers.flatMap((r) => r.projectIds) ?? []),
    ]),
  ];
  const statusQueries = useQueries({
    queries: projectIds.map((id) => ({
      queryKey: factoryKeys.status(id),
      queryFn: () => client.factory.status(id),
      enabled: open && Boolean(data),
    })),
  });
  const tunings = new Map<string, FactoryTuning>();
  projectIds.forEach((id, i) => {
    const tuning = statusQueries[i]?.data?.tuning;
    if (tuning) tunings.set(id, tuning);
  });

  const since = data
    ? new Date(data.since).toLocaleDateString([], {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-4">
      <details
        className="group rounded-xl border border-border bg-card/40 text-xs"
        data-testid="model-scores"
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 font-medium">
          <BarChart3 className="size-4 text-muted-foreground" aria-hidden />
          Model scores
          <span className="min-w-0 truncate font-normal text-muted-foreground">
            · accepted, sent back and failed per model, across projects
          </span>
        </summary>
        {open && (
          <div className="space-y-3 border-t border-border/60 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Window"
                value={`${days}` as const}
                options={WINDOWS}
                onChange={(v) => setDays(Number(v) as ScorecardDays)}
              />
              {data && since && (
                <span className="text-muted-foreground" data-testid="model-scores-window">
                  Last {data.days} days · since {since} · {data.finished} finished
                </span>
              )}
            </div>
            {error ? (
              <p className="py-4 text-center text-status-failed">
                Couldn't load model scores: {error.message}
              </p>
            ) : !data || data.days !== days ? (
              <Skeleton className="h-24 w-full rounded-md" />
            ) : data.builders.length === 0 && data.reviewers.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-muted-foreground">
                No data in the last {days} days: no finished factory work, and no builder or
                reviewer model is currently chosen in any project's settings.
              </p>
            ) : (
              <>
                <KindTable
                  title="Builders"
                  kind="builder"
                  rows={data.builders}
                  days={days}
                  names={names}
                  providers={providers}
                  byId={byId}
                  tunings={tunings}
                  onSettings={setSettingsProject}
                />
                <KindTable
                  title="Reviewers"
                  kind="reviewer"
                  rows={data.reviewers}
                  days={days}
                  names={names}
                  providers={providers}
                  byId={byId}
                  tunings={tunings}
                  onSettings={setSettingsProject}
                />
              </>
            )}
            <p className="px-1 text-2xs text-muted-foreground">
              Accepted merged with no revise round and was not reverted. Sent back merged only after
              revise rounds (a failed review or check) or was reverted. Failed failed from its own
              work. Each item counts for the builder and reviewer of its last attempt;
              infrastructure failures, rejected and escalated work and the factory's own reverts
              don't count. A model with no finished work in the window reads as no data, not as work
              with no failures. Fewer than {SMALL_SAMPLE} finished items is a small sample.
            </p>
          </div>
        )}
      </details>
      {settingsProject && (
        <AutonomyDialog
          project={settingsProject}
          open={settingsProject !== null}
          onOpenChange={(next) => {
            if (!next) setSettingsProject(null);
          }}
        />
      )}
    </div>
  );
}

function KindTable(props: {
  title: string;
  kind: Kind;
  rows: FactoryModelScoreRow[];
  days: ScorecardDays;
  names: (id: string) => string;
  providers: readonly ProviderInfo[];
  byId: ReadonlyMap<string, Project>;
  tunings: ReadonlyMap<string, FactoryTuning>;
  onSettings: (project: Project) => void;
}) {
  const { title, kind, rows, days } = props;
  return (
    <section aria-label={title} className="space-y-1">
      <h3 className="text-[13px] font-medium">{title}</h3>
      {rows.length === 0 ? (
        <p className="px-1 py-2 text-muted-foreground">No data in the last {days} days.</p>
      ) : (
        <div className="overflow-x-auto">
          <Table className="text-xs" data-testid={`model-scores-${kind}s`}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-8 text-2xs">Model</TableHead>
                {["Accepted", "Sent back", "Failed", "Finished"].map((label) => (
                  <TableHead key={label} className="h-8 text-right text-2xs">
                    {label}
                  </TableHead>
                ))}
                <TableHead className="h-8 text-2xs">Projects</TableHead>
                <TableHead className="h-8 text-2xs">Choices</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <ScoreRow
                  key={JSON.stringify(row.agent)}
                  row={row}
                  kind={kind}
                  names={props.names}
                  providers={props.providers}
                  byId={props.byId}
                  tunings={props.tunings}
                  onSettings={props.onSettings}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

function ScoreRow(props: {
  row: FactoryModelScoreRow;
  kind: Kind;
  names: (id: string) => string;
  providers: readonly ProviderInfo[];
  byId: ReadonlyMap<string, Project>;
  tunings: ReadonlyMap<string, FactoryTuning>;
  onSettings: (project: Project) => void;
}) {
  const { row, names, byId } = props;
  // Archived projects are excluded by the server and absent from the snapshot; never show a raw id.
  const projectNames = row.projectIds
    .map((id) => byId.get(id)?.name ?? "Archived project")
    .join(", ");
  return (
    <TableRow data-testid="model-score-row">
      <TableCell className="max-w-64 py-1.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <AgentLabel agent={row.agent} names={names} />
          {isSmallSample(row) && (
            <span
              className="rounded-full border border-border px-1.5 py-px text-2xs text-muted-foreground"
              title={`Only ${row.finished} finished item${row.finished === 1 ? "" : "s"} in this window: too little to judge the model on`}
            >
              Small sample
            </span>
          )}
        </span>
      </TableCell>
      {row.finished === 0 ? (
        <>
          <TableCell
            colSpan={3}
            className="py-1.5 text-right text-muted-foreground italic"
            title="This model is currently chosen but did no finished work in the window"
          >
            No data
          </TableCell>
          <Num>—</Num>
        </>
      ) : (
        <>
          <Num>{row.accepted}</Num>
          <Num className={cn(row.sentBack > 0 && "text-status-waiting")}>{row.sentBack}</Num>
          <Num className={cn(row.failed > 0 && "text-status-failed")}>{row.failed}</Num>
          <Num>{row.finished}</Num>
        </>
      )}
      <TableCell className="max-w-40 py-1.5" title={projectNames || undefined}>
        <span className="block truncate text-muted-foreground">{projectNames || "—"}</span>
      </TableCell>
      <TableCell className="py-1.5">
        <RowChoices
          row={row}
          kind={props.kind}
          names={names}
          providers={props.providers}
          byId={byId}
          tunings={props.tunings}
          onSettings={props.onSettings}
        />
      </TableCell>
    </TableRow>
  );
}

/** The row's projects as choices: drop the model there, or open that project's Agents settings. */
function RowChoices(props: {
  row: FactoryModelScoreRow;
  kind: Kind;
  names: (id: string) => string;
  providers: readonly ProviderInfo[];
  byId: ReadonlyMap<string, Project>;
  tunings: ReadonlyMap<string, FactoryTuning>;
  onSettings: (project: Project) => void;
}) {
  const { row, byId, tunings } = props;
  if (!row.agent) return <span className="text-muted-foreground">—</span>;
  const projects = row.projectIds.map((id) => byId.get(id)).filter((p): p is Project => Boolean(p));
  if (projects.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-col items-start gap-1">
      {projects.map((project) => (
        <span key={project.id} className="flex items-center gap-1">
          <DropChoiceButton
            row={row}
            kind={props.kind}
            names={props.names}
            providers={props.providers}
            project={project}
            tuning={tunings.get(project.id)}
          />
          <Button
            size="xs"
            variant="ghost"
            onClick={() => props.onSettings(project)}
            title={`Open ${project.name}'s factory settings (Agents)`}
          >
            <Settings2 /> {project.name}
          </Button>
        </span>
      ))}
    </span>
  );
}

/**
 * "Drop from choices" for one project: removes the model from the project's builder or
 * reviewer choices through the existing Agents settings (`setMode` tuning). Shown only where
 * the settings actually choose the model for this role.
 */
function DropChoiceButton(props: {
  row: FactoryModelScoreRow;
  kind: Kind;
  names: (id: string) => string;
  providers: readonly ProviderInfo[];
  project: Project;
  tuning: FactoryTuning | undefined;
}) {
  const { row, kind, names, providers, project, tuning } = props;
  const client = useClient();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const agent = row.agent;
  const patch = agent && tuning ? dropModelPatch(tuning, kind, agent, providers) : null;
  const drop = useMutation({
    mutationFn: () => {
      if (!patch) throw new Error("This model is not a choice in this project");
      return client.factory.setMode(project.id, { mode: project.autonomyMode, tuning: patch });
    },
    onSuccess: async () => {
      setConfirm(false);
      toast.success(`Dropped from ${project.name}'s ${kind} choices`, {
        description: `${agent ? agentLabel(agent, names) : ""} will no longer be picked for new ${kind} work there.`,
      });
      await queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e) => toast.error("Couldn't drop the model", { description: modeErrorText(e) }),
  });
  if (!agent || !patch) return null;
  const label = agentLabel(agent, names);
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        disabled={drop.isPending}
        onClick={() => setConfirm(true)}
        title={`Drop ${label} from ${project.name}'s ${kind} choices`}
      >
        Drop · {project.name}
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Drop {label} from {project.name}'s {kind} choices?
            </AlertDialogTitle>
            <AlertDialogDescription>
              New {kind} work in {project.name} will no longer start on {label}: where it was the
              chosen model, the provider's default model applies instead, and fallback entries
              naming it are removed. Work already in flight keeps its agent. A provider's own
              default or automatic fallback can still reach that provider's default model; pick a
              different model in Agents settings to avoid it entirely.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => drop.mutate()}>Drop it</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function agentLabel(agent: ScorecardAgent, names: (id: string) => string): string {
  return `${names(agent.provider)} · ${agent.model ?? "default model"}`;
}

function AgentLabel({
  agent,
  names,
}: {
  agent: ScorecardAgent | null;
  names: (id: string) => string;
}) {
  if (!agent) return <span className="text-muted-foreground">No review</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" title={agentLabel(agent, names)}>
      <ProviderMark provider={agent.provider} className="size-3.5 text-[8px]" />
      <span className="font-medium">{names(agent.provider)}</span>
      <span className="truncate font-mono text-2xs text-muted-foreground">
        {agent.model ?? "default model"}
      </span>
    </span>
  );
}

function Num(props: { children: ReactNode; className?: string }) {
  return (
    <TableCell className={cn("py-1.5 text-right whitespace-nowrap tabular-nums", props.className)}>
      {props.children}
    </TableCell>
  );
}
