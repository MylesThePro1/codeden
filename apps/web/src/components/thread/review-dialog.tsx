import {
  type ProviderInfo,
  REVIEW_FOCUS_MAX,
  type ReviewSessionRequest,
  type Session,
  type SetupCheck,
} from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ScanSearch } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { Availability, ModelChoice } from "@/components/composer/model-picker/logic";
import {
  availabilityProblem,
  ContinuationDialog,
  continuationRequest,
  useContinuationChoice,
} from "@/components/thread/continuation-dialog";
import { Dialog } from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { useRecheckSetup, useSession, useSnapshotData } from "@/lib/queries";
import { useReviewBlocked } from "@/lib/session-actions";
import { useUiStore } from "@/stores/ui";
import { useUnsaved } from "@/stores/unsaved";
import { initialHandoffChoice } from "./handoff-dialog";

/**
 * The provider and model a review starts with: the one asked for, else the first other provider
 * that can run and enforce read-only (a second opinion is most independent on another
 * provider), else the session's own. Only providers reporting `capabilities.readOnly` are
 * candidates, never chosen by name. The same provider keeps the session's model and effort.
 */
export function initialReviewChoice(
  session: Session,
  providers: readonly ProviderInfo[],
  asked: string | null,
  checks?: readonly SetupCheck[],
): ModelChoice {
  const readOnly = providers.filter((p) => p.capabilities.readOnly);
  return initialHandoffChoice(session, readOnly, asked, checks);
}

/**
 * Why `target` can't review, or null when it can: it must be able to start (`availability`,
 * from the setup checks) and enforce read-only permissions natively (the server refuses the
 * same, §9). Read from `ProviderCapabilities`, never the provider's name.
 */
export function reviewTargetProblem(target: ProviderInfo | undefined, availability?: Availability) {
  const notReady = availabilityProblem(target, availability);
  if (notReady) return notReady;
  if (!target) return null;
  if (!target.capabilities.readOnly) {
    return `${target.displayName} can't run read-only sessions, so it can't review.`;
  }
  return null;
}

/**
 * Review a session's changes (§9): a new read-only session on the chosen provider with this
 * one's code and a review brief, then open it. Setting up its worktree waits for the source's
 * latest checkpoint, so a loading toast shows meanwhile.
 */
function useReviewSession(session: Session) {
  const client = useClient();
  const navigate = useNavigate();
  const providers = useSnapshotData((s) => s.runner.providers, []);
  return useMutation({
    mutationFn: (req: ReviewSessionRequest) => client.reviewSession(session.id, req),
    onMutate: () => ({ toastId: toast.loading("Starting the review…") }),
    onSuccess: ({ sessionId }, req, context) => {
      const name = providers.find((p) => p.id === req.provider)?.displayName ?? req.provider;
      toast.success(`${name} is reviewing this session's changes`, {
        id: context?.toastId,
        description: "It works read-only on a copy of the code. This session is unchanged.",
      });
      void navigate({ to: "/sessions/$sessionId", params: { sessionId } });
    },
    onError: (error, _vars, context) =>
      toast.error(error instanceof Error ? error.message : String(error), {
        id: context?.toastId,
      }),
  });
}

/**
 * "Review with another agent" (§9): an independent, read-only review of a session's changes by
 * a new session, usually on another provider. Opened from the thread header's ⋯ menu, the
 * command palette or the GitHub panel's pull request section (`useUiStore().review`).
 */
export function ReviewDialog() {
  const target = useUiStore((s) => s.review);
  const setReview = useUiStore((s) => s.setReview);
  const session = useSession(target?.sessionId);
  const open = Boolean(target && session);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && setReview(null)}>
      {target && session && (
        <ReviewForm
          key={`${session.id}:${target.provider ?? ""}`}
          session={session}
          asked={target.provider}
          onDone={() => setReview(null)}
        />
      )}
    </Dialog>
  );
}

function ReviewForm({
  session,
  asked,
  onDone,
}: {
  session: Session;
  asked: string | null;
  onDone: () => void;
}) {
  const { providers, choice, setPicked, target, availability } = useContinuationChoice(
    session,
    asked,
    initialReviewChoice,
  );
  const { value: focus, set: setFocus, drop } = useUnsaved(`review:${session.id}`, "");
  const review = useReviewSession(session);
  const blocked = useReviewBlocked(session);
  const recheck = useRecheckSetup();
  const name = target?.displayName ?? choice.provider;
  const problem = blocked ?? reviewTargetProblem(target, availability);
  const sameProvider = choice.provider === session.provider;
  const submit = () => {
    if (problem || review.isPending) return;
    review.mutate(
      {
        ...continuationRequest(choice),
        ...(focus.trim() ? { focus: focus.trim() } : {}),
      },
      {
        onSuccess: () => {
          drop();
          onDone();
        },
      },
    );
  };

  return (
    <ContinuationDialog
      testId="review-dialog"
      icon={<ScanSearch className="size-4 text-muted-foreground" />}
      title="Review with another agent"
      description="A new session reviews this session's changes and reports a verdict with its findings. It gets a copy of the code (a new branch with the uncommitted changes) and a brief of the task, and it's read-only: it can run checks but can't edit, commit or push. This session stays as it is."
      pickerLabel="Review with"
      pickerHint={
        sameProvider &&
        !problem && (
          <p className="text-xs text-muted-foreground">
            Same provider as this session. Another provider gives a more independent opinion.
          </p>
        )
      }
      session={session}
      providers={providers}
      choice={choice}
      onPick={setPicked}
      pending={review.isPending}
      fieldId="review-focus"
      fieldLabel="What should it focus on?"
      fieldValue={focus}
      fieldMax={REVIEW_FOCUS_MAX}
      fieldPlaceholder="Correctness, tests, security and the project's conventions"
      onFieldChange={setFocus}
      onSubmit={submit}
      onCancel={onDone}
      problem={problem}
      blocked={blocked}
      target={target}
      availability={availability}
      rechecking={recheck.isPending}
      onRecheck={() => recheck.mutate()}
      submitLabel={`Start review on ${name}`}
    />
  );
}
