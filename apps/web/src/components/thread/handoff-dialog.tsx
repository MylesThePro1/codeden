import {
  HANDOFF_NOTE_MAX,
  type ProviderInfo,
  type Session,
  type SetupCheck,
} from "@codeden/contracts";
import { ArrowRightLeft, Loader2 } from "lucide-react";
import { useState } from "react";
import {
  type Availability,
  type ModelChoice,
  providerAvailability,
} from "@/components/composer/model-picker/logic";
import {
  availabilityProblem,
  ContinuationDialog,
  continuationRequest,
  useContinuationChoice,
} from "@/components/thread/continuation-dialog";
import { Dialog } from "@/components/ui/dialog";
import { useRecheckSetup, useSession } from "@/lib/queries";
import { useHandoffBlocked, useHandoffSession } from "@/lib/session-actions";
import { useUiStore } from "@/stores/ui";
import { useUnsaved } from "@/stores/unsaved";

/**
 * The provider and model a handoff starts with: the one asked for, else the first other
 * provider that can run (handing off is mostly about switching, often because this provider hit
 * its limit), else the session's own. Availability comes from the setup `checks`; before they
 * load every provider counts as ready. The same provider keeps the session's model and effort;
 * another starts from its defaults.
 */
export function initialHandoffChoice(
  session: Session,
  providers: readonly ProviderInfo[],
  asked: string | null,
  checks?: readonly SetupCheck[],
): ModelChoice {
  const provider =
    (asked && providers.some((p) => p.id === asked) ? asked : null) ??
    providers.find((p) => p.id !== session.provider && providerAvailability(p.id, checks).ready)
      ?.id ??
    session.provider;
  return provider === session.provider
    ? { provider, model: session.model, effort: session.effort, speed: session.speed }
    : { provider, model: null, effort: null };
}

/**
 * Why `target` can't continue this session, or null when it can: it must be able to start
 * (`availability`, from the setup checks), and take this session's permissions (the server
 * refuses the same, §9): read-only needs native enforcement, and a session still planning needs
 * plan mode. Read from `ProviderCapabilities`, never the provider's name.
 */
export function handoffTargetProblem(
  session: Session,
  target: ProviderInfo | undefined,
  availability?: Availability,
) {
  const notReady = availabilityProblem(target, availability);
  if (notReady) return notReady;
  if (!target) return null;
  if (session.autonomy === "read_only" && !target.capabilities.readOnly) {
    return `${target.displayName} can't run read-only sessions. Change this session's permissions first.`;
  }
  if (session.planMode && !target.capabilities.planMode) {
    return `${target.displayName} has no plan mode, and this session is still planning. Approve or leave its plan first.`;
  }
  return null;
}

/**
 * "Hand off" (§9): continue a session in a new one, on any provider. Opened from the thread
 * header's ⋯ menu, the command palette or another provider's tile in the session's model
 * picker (`useUiStore().handoff`).
 */
export function HandoffDialog() {
  const target = useUiStore((s) => s.handoff);
  const setHandoff = useUiStore((s) => s.setHandoff);
  const session = useSession(target?.sessionId);
  const open = Boolean(target && session);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && setHandoff(null)}>
      {target && session && (
        <HandoffForm
          key={`${session.id}:${target.provider ?? ""}`}
          session={session}
          asked={target.provider}
          onDone={() => setHandoff(null)}
        />
      )}
    </Dialog>
  );
}

function HandoffForm({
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
    initialHandoffChoice,
  );
  const { value: note, set: setNote, drop } = useUnsaved(`handoff:${session.id}`, "");
  const handoff = useHandoffSession(session);
  const blocked = useHandoffBlocked(session);
  const recheck = useRecheckSetup();
  const name = target?.displayName ?? choice.provider;
  const problem = blocked ?? handoffTargetProblem(session, target, availability);
  const submit = () => {
    if (problem || handoff.isPending) return;
    handoff.mutate(
      {
        ...continuationRequest(choice),
        ...(note.trim() ? { note: note.trim() } : {}),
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
      testId="handoff-dialog"
      icon={<ArrowRightLeft className="size-4 text-muted-foreground" />}
      title="Hand off this session"
      description="Continue the work in a new session, on any provider. It starts from this session's code (a new branch with its uncommitted changes) and a brief of what was done. The conversation itself isn't copied, and this session stays as it is."
      pickerLabel="Continue with"
      session={session}
      providers={providers}
      choice={choice}
      onPick={setPicked}
      pending={handoff.isPending}
      fieldId="handoff-note"
      fieldLabel="What should it do next?"
      fieldValue={note}
      fieldMax={HANDOFF_NOTE_MAX}
      fieldPlaceholder="Continue where it left off"
      onFieldChange={setNote}
      onSubmit={submit}
      onCancel={onDone}
      problem={problem}
      blocked={blocked}
      target={target}
      availability={availability}
      rechecking={recheck.isPending}
      onRecheck={() => recheck.mutate()}
      pendingNote={
        handoff.isPending ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            Writing the handoff brief… This can take a few seconds.
          </p>
        ) : undefined
      }
      submitLabel={`Continue in new ${name} session`}
    />
  );
}
