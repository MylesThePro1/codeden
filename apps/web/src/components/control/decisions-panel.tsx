import type { Decision, DecisionScope, DecisionScopeGroup } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Gavel, Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { ago, clockTime } from "@/lib/format";
import { useSnapshotData } from "@/lib/queries";

function scopeLabel(scope: DecisionScope, projectName: string | null): string {
  if (scope.kind === "global") return "Global (all projects)";
  return projectName ?? scope.projectId;
}

function DecisionRow({ decision, superseded }: { decision: Decision; superseded?: boolean }) {
  return (
    <div className={superseded ? "text-muted-foreground" : ""}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className={superseded ? "text-xs" : "text-sm font-medium"}>{decision.topic}</span>
        <span className="text-[11px] text-muted-foreground">
          {superseded ? "superseded" : "active"} · {ago(decision.createdAt)} (
          {clockTime(decision.createdAt)})
        </span>
      </div>
      <p
        className={
          superseded ? "mt-0.5 text-xs whitespace-pre-wrap" : "mt-0.5 text-sm whitespace-pre-wrap"
        }
      >
        {decision.body}
      </p>
    </div>
  );
}

function TopicBlock({ active, history }: { active: Decision; history: Decision[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-border/60 bg-background/40 p-2.5">
      <DecisionRow decision={active} />
      {history.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            {history.length} previous {history.length === 1 ? "decision" : "decisions"} (replaced)
          </button>
          {open && (
            <div className="mt-2 space-y-2 border-l border-border/60 pl-3">
              {history.map((d) => (
                <DecisionRow key={d.id} decision={d} superseded />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Group({ group }: { group: DecisionScopeGroup }) {
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">
        {scopeLabel(group.scope, group.projectName)}
      </h3>
      {group.topics.length === 0 ? (
        <p className="text-xs text-muted-foreground">No decisions recorded.</p>
      ) : (
        <div className="space-y-2">
          {group.topics.map((t) => (
            <TopicBlock key={t.active.id} active={t.active} history={t.history} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Control page owner decisions (#216): recorded once, followed by every session. A newer
 * decision on the same topic replaces the older one; history is kept and shown.
 */
export function DecisionsPanel() {
  const client = useClient();
  const queryClient = useQueryClient();
  const projects = useSnapshotData((s) => s.projects, []);
  const decisions = useQuery({
    queryKey: ["control-decisions"],
    queryFn: () => client.listDecisions(),
  });

  const [scopeValue, setScopeValue] = useState("global");
  const [topic, setTopic] = useState("");
  const [body, setBody] = useState("");

  const record = useMutation({
    mutationFn: () => {
      const scope: DecisionScope =
        scopeValue === "global" ? { kind: "global" } : { kind: "project", projectId: scopeValue };
      return client.recordDecision({ scope, topic, body });
    },
    onSuccess: (res) => {
      setTopic("");
      setBody("");
      void queryClient.invalidateQueries({ queryKey: ["control-decisions"] });
      toast.success(res.superseded ? "Decision recorded (replaced previous)" : "Decision recorded");
    },
    onError: (e: Error) => toast.error("Could not record decision", { description: e.message }),
  });

  const canSave = topic.trim().length > 0 && body.trim().length > 0 && !record.isPending;

  return (
    <section className="rounded-xl border border-border bg-card/40 p-3" aria-label="Decisions">
      <div className="flex items-center gap-2">
        <Gavel className="size-4 text-muted-foreground" />
        <h2 className="text-sm font-medium">Decisions</h2>
        <span className="text-xs text-muted-foreground">Saved once, followed by every session</span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Record a decision for all projects or one project. A newer decision on the same topic
        replaces the older one. Agents follow active decisions but cannot edit or delete them.
      </p>

      <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label htmlFor="decision-scope" className="text-xs font-medium">
              Scope
            </label>
            <Select value={scopeValue} onValueChange={setScopeValue}>
              <SelectTrigger id="decision-scope" size="sm" className="mt-1 w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="global">Global (all projects)</SelectItem>
                {projects
                  .filter((p) => !p.archivedAt)
                  .map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-[16rem] flex-1">
            <label htmlFor="decision-topic" className="text-xs font-medium">
              Topic (stable key)
            </label>
            <Input
              id="decision-topic"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g. Package manager"
              className="mt-1"
            />
          </div>
        </div>
        <div>
          <label htmlFor="decision-body" className="text-xs font-medium">
            Decision
          </label>
          <Textarea
            id="decision-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="What was decided, and what to do."
            className="mt-1 min-h-20"
          />
        </div>
        <Button size="sm" onClick={() => record.mutate()} disabled={!canSave}>
          {record.isPending ? <Loader2 className="animate-spin" /> : <Plus />}
          Record decision
        </Button>
      </div>

      <div className="mt-4 space-y-4 border-t border-border/60 pt-3">
        {decisions.isPending ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Loading decisions.
          </p>
        ) : decisions.isError ? (
          <p className="text-xs text-destructive">{decisions.error.message}</p>
        ) : (
          (decisions.data?.groups ?? []).map((g) => (
            <Group key={g.scope.kind === "global" ? "global" : g.scope.projectId} group={g} />
          ))
        )}
      </div>
    </section>
  );
}
