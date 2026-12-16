import type {
  FactoryItem,
  FactorySplitDecisionRequest,
  FactorySplitPart,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Scissors, X } from "lucide-react";
import { toast } from "sonner";
import { SectionLabel } from "@/components/common/bits";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { ago } from "@/lib/format";

/**
 * A proposed split (#649, `FactoryTuning.splitIssues` "propose"): the factory plans typed child
 * issues and files nothing until you confirm. Confirming files them (the parent then only tracks
 * them); rejecting keeps the issue whole. Used on the item page and on the split's inbox card.
 */

/** Confirm or reject a split that waits for you. The decision carries the proposal's version. */
export function SplitDecision({
  projectId,
  itemId,
  version,
  compact = false,
}: {
  projectId: string;
  itemId: string;
  /** The version of the proposal shown (`FactorySplitProposal.proposedAt`). */
  version: string;
  /** Smaller buttons, for an inbox card. */
  compact?: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const decide = useMutation({
    mutationFn: (req: FactorySplitDecisionRequest) =>
      client.factory.decideSplit(projectId, itemId, { ...req, version }),
    onSuccess: (_item, req) => {
      toast.success(
        req.decision === "confirm"
          ? "Split confirmed: the child issues are filed"
          : "Split rejected: the issue builds whole",
      );
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e: Error) => {
      toast.error("Couldn't record your decision", { description: e.message });
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
  });
  const size = compact ? "sm" : "default";
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="split-decision">
      <Button
        size={size}
        onClick={() => decide.mutate({ decision: "confirm" })}
        disabled={decide.isPending}
      >
        <Check /> Confirm split
      </Button>
      <Button
        size={size}
        variant="outline"
        onClick={() => decide.mutate({ decision: "reject" })}
        disabled={decide.isPending}
      >
        <X /> Reject: keep whole
      </Button>
    </div>
  );
}

/** The proposed pieces as a numbered list, with what each must land after. */
export function SplitPartList({ parts }: { parts: FactorySplitPart[] }) {
  return (
    <ol className="space-y-2">
      {parts.map((part, i) => (
        <li key={part.title}>
          <span className="font-medium">
            {i + 1}. {part.title}
          </span>{" "}
          <span className="text-muted-foreground">({part.type})</span>
          {part.dependsOn.length > 0 && (
            <span className="text-muted-foreground">
              {" "}
              — after {part.dependsOn.map((n) => `part ${n + 1}`).join(", ")}
            </span>
          )}
          <ul className="mt-0.5 list-disc pl-5 text-muted-foreground">
            {part.acceptanceCriteria.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

/**
 * The proposed split on the item page: the pieces, and the decision controls while it waits.
 * Nothing for an item with no proposal (split off, automatic, or already decided).
 */
export function SplitProposalCard({ item, projectId }: { item: FactoryItem; projectId: string }) {
  const proposal = item.splitProposal;
  if (!proposal) return null;
  return (
    <section data-testid="split-proposal">
      <SectionLabel className="mb-2">Proposed split</SectionLabel>
      <div className="space-y-3 rounded-xl border border-status-waiting/35 bg-status-waiting/[0.06] p-4 text-[13px]">
        <p className="leading-relaxed">
          <Scissors className="mr-1 inline size-3.5 shrink-0" />
          <span className="font-medium">The factory proposes splitting this issue</span>
          <span className="text-muted-foreground">
            {" "}
            (proposed {ago(proposal.proposedAt)}). Nothing is filed and it does not build until you
            confirm; rejecting keeps it whole.
          </span>
        </p>
        <SplitPartList parts={proposal.parts} />
        <SplitDecision projectId={projectId} itemId={item.id} version={proposal.proposedAt} />
      </div>
    </section>
  );
}
