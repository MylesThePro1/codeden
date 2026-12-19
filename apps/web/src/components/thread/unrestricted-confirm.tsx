import type { AutonomyLevel } from "@codeden/contracts";
import { AlertTriangle } from "lucide-react";
import { type ReactNode, useState } from "react";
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

/** What `useUnrestrictedConfirm` gives a picker. */
export interface UnrestrictedConfirm {
  /** Ask first for `unrestricted`; apply every other level now. */
  choose: (level: AutonomyLevel, apply: (level: AutonomyLevel) => void) => void;
  /** The confirmation dialog, to render next to the picker. */
  dialog: ReactNode;
}

/**
 * The one-time confirmation behind the Unrestricted level (§11.2): it is never a silent
 * dropdown choice. It names what the level gives away and what stays refused, and nothing
 * changes until the person confirms.
 */
export function useUnrestrictedConfirm(): UnrestrictedConfirm {
  const [pending, setPending] = useState<{ apply: () => void } | null>(null);
  const choose = (level: AutonomyLevel, apply: (level: AutonomyLevel) => void) => {
    if (level === "unrestricted") setPending({ apply: () => apply(level) });
    else apply(level);
  };
  const dialog = (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-status-failed">
            <AlertTriangle className="size-5 shrink-0" />
            Enable Unrestricted permissions?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-[13px] leading-relaxed">
              <p>
                Above Full, the agent acts anywhere on this machine and never asks for approval, for
                this session or for every subagent and child session it starts: it also runs what
                Full still asks about, such as writes outside the worktree, force pushes, publishing
                and deploying.
              </p>
              <p>
                CodeDen still refuses its own credentials, agent logins and allow-lists, secrets
                files and actions it can't read. Those refusals are the only guard left: this is not
                a sandbox. Use it only on a machine or sandbox you can afford to lose.
              </p>
              <p>
                Every action auto-approved at this level is recorded in the transcript's audit
                trail, searchable with "Unrestricted".
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-status-failed text-white hover:bg-status-failed/90"
            onClick={() => {
              pending?.apply();
              setPending(null);
            }}
          >
            Enable Unrestricted
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { choose, dialog };
}
