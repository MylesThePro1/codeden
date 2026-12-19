import type { AutonomyLevel } from "@codeden/contracts";
import { AlertTriangle } from "lucide-react";
import { AUTONOMY, AUTONOMY_LEVELS, isUnrestricted } from "@/components/thread/autonomy";
import { useUnrestrictedConfirm } from "@/components/thread/unrestricted-confirm";
import { cn } from "@/lib/utils";

/**
 * Permissions of the sessions an automation starts (§11.2), as the ladder Read-only ->
 * Supervised -> Auto -> Full -> Unrestricted with one plain line each. Read-only is disabled
 * when the chosen provider cannot enforce it; Unrestricted needs the explicit confirmation
 * every picker of it does.
 */
export function PermissionsField({
  value,
  onChange,
  disabled,
  readOnlySupported = true,
}: {
  value: AutonomyLevel;
  onChange: (v: AutonomyLevel) => void;
  disabled?: boolean;
  readOnlySupported?: boolean;
}) {
  const { choose, dialog } = useUnrestrictedConfirm();
  return (
    <div className="space-y-2">
      <fieldset
        aria-label="Permissions"
        className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5"
        data-testid="permissions-field"
      >
        {AUTONOMY_LEVELS.map((level) => {
          const o = AUTONOMY[level];
          const unavailable = level === "read_only" && !readOnlySupported;
          const selected = level === value;
          const danger = isUnrestricted(level);
          return (
            <button
              key={level}
              type="button"
              aria-pressed={selected}
              disabled={disabled || unavailable}
              onClick={() => choose(level, onChange)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-lg border border-border bg-surface px-3 py-2.5 text-left transition-colors hover:border-primary/40 disabled:pointer-events-none disabled:opacity-55",
                selected && "border-primary/60 bg-primary/[0.06] ring-1 ring-primary/30",
                danger &&
                  (selected
                    ? "border-status-failed/60 bg-status-failed/[0.07] ring-status-failed/30"
                    : "border-status-failed/30 hover:border-status-failed/50"),
              )}
            >
              <span className="flex items-center gap-1.5 text-[13px] font-medium">
                <o.icon className={cn("size-3.5", o.tone)} /> {o.label}
              </span>
              <span className="text-3xs leading-snug text-muted-foreground">
                {unavailable ? "This provider can't enforce read-only." : o.description}
              </span>
            </button>
          );
        })}
      </fieldset>
      {value === "full" && (
        <p className="flex items-start gap-1.5 text-2xs text-status-waiting">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          Full runs routine repo work without asking, even unattended, and still asks for the
          dangerous set (secrets, writes outside the workspace, protected branches, publishing). Use
          it only for work you trust.
        </p>
      )}
      {value === "unrestricted" && (
        <p className="flex items-start gap-1.5 text-2xs text-status-failed">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          Unrestricted never asks at all, subagents included, and acts anywhere on this machine.
          CodeDen's own credentials, agent logins and allow-lists, and secrets files are still
          refused. Use it only on a machine or sandbox you can afford to lose.
        </p>
      )}
      {dialog}
    </div>
  );
}
