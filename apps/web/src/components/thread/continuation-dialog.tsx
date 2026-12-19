import type { ProviderInfo, Session, SetupCheck } from "@codeden/contracts";
import { Loader2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type Availability,
  lowerFirst,
  type ModelChoice,
  providerAvailability,
} from "@/components/composer/model-picker/logic";
import { ModelPicker } from "@/components/composer/model-picker/model-picker";
import { useEnabledProviders } from "@/components/composer/model-picker/use-model-settings";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSetupStatus, useSnapshotData } from "@/lib/queries";

/** Why `target` can't start a session right now, from the setup checks, or null when it can. */
export function availabilityProblem(
  target: ProviderInfo | undefined,
  availability?: Availability,
): string | null {
  if (!target) return null;
  if (availability && !availability.ready) {
    return `${target.displayName} can't start sessions: ${lowerFirst(availability.reason ?? "Not ready")}.`;
  }
  return null;
}

/** The provider, checks and model a continuation starts with, and the user's pick once made. */
export function useContinuationChoice(
  session: Session,
  asked: string | null,
  initial: (
    session: Session,
    providers: readonly ProviderInfo[],
    asked: string | null,
    checks?: readonly SetupCheck[],
  ) => ModelChoice,
) {
  const providers = useEnabledProviders(
    useSnapshotData((s) => s.runner.providers, []),
    session.provider,
  );
  const checks = useSetupStatus({ staleTime: 60_000 }).data?.checks;
  // Until the user picks, the default follows the setup checks as they arrive.
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const choice = picked ?? initial(session, providers, asked, checks);
  const target = providers.find((p) => p.id === choice.provider);
  const availability = providerAvailability(choice.provider, checks);
  return { providers, choice, setPicked, target, availability };
}

/** The request fields a handoff and a review send for the chosen provider and model. */
export function continuationRequest(choice: ModelChoice) {
  return {
    provider: choice.provider,
    ...(choice.model ? { model: choice.model } : {}),
    speed: choice.speed ?? null,
    ...(choice.effort ? { effort: choice.effort } : {}),
  };
}

interface ContinuationDialogProps {
  testId: string;
  icon: ReactNode;
  title: string;
  description: string;
  pickerLabel: string;
  pickerHint?: ReactNode;
  session: Session;
  providers: ProviderInfo[];
  choice: ModelChoice;
  onPick: (choice: ModelChoice) => void;
  pending: boolean;
  fieldId: string;
  fieldLabel: string;
  fieldValue: string;
  fieldMax: number;
  fieldPlaceholder: string;
  onFieldChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  problem: string | null;
  blocked: string | null;
  target: ProviderInfo | undefined;
  availability: Availability;
  rechecking: boolean;
  onRecheck: () => void;
  pendingNote?: ReactNode;
  submitLabel: string;
}

/**
 * The shell a handoff and a review dialog share: picking the provider and model, the optional
 * note or focus, why it can't run, the setup hint and the footer. What each says and sends stays
 * in its own dialog.
 */
export function ContinuationDialog({
  testId,
  icon,
  title,
  description,
  pickerLabel,
  pickerHint,
  session,
  providers,
  choice,
  onPick,
  pending,
  fieldId,
  fieldLabel,
  fieldValue,
  fieldMax,
  fieldPlaceholder,
  onFieldChange,
  onSubmit,
  onCancel,
  problem,
  blocked,
  target,
  availability,
  rechecking,
  onRecheck,
  pendingNote,
  submitLabel,
}: ContinuationDialogProps) {
  return (
    <DialogContent className="sm:max-w-lg" data-testid={testId}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {icon} {title}
        </DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label>{pickerLabel}</Label>
          <div className="w-fit rounded-lg border border-border px-1 py-0.5">
            <ModelPicker
              providers={providers}
              projectId={session.projectId}
              value={choice}
              onChange={onPick}
              disabled={pending}
            />
          </div>
          {pickerHint}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={fieldId}>
            {fieldLabel} <span className="font-normal text-muted-foreground">Optional</span>
          </Label>
          <Textarea
            id={fieldId}
            value={fieldValue}
            maxLength={fieldMax}
            rows={3}
            placeholder={fieldPlaceholder}
            disabled={pending}
            onChange={(e) => onFieldChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                onSubmit();
              }
            }}
          />
        </div>
        {problem && (
          <p className="text-xs text-status-waiting" role="status">
            {problem}
          </p>
        )}
        {target && !blocked && !availability.ready && (
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              {availability.command ? (
                <>
                  Run{" "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono">
                    {availability.command}
                  </code>{" "}
                  in a terminal, then check again.
                </>
              ) : (
                "Set it up, then check again."
              )}
            </span>
            <Button variant="outline" size="xs" disabled={rechecking} onClick={onRecheck}>
              {rechecking ? "Checking…" : "Check again"}
            </Button>
          </div>
        )}
        {pendingNote}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button onClick={onSubmit} disabled={problem !== null || pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {submitLabel}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
