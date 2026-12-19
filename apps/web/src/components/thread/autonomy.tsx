import type { AutonomyLevel, ProviderInfo } from "@codeden/contracts";
import { Eye, type LucideIcon, ShieldAlert, ShieldCheck, ShieldOff, ShieldX } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The permission levels of an agent session (§11.2), from Read-only to Unrestricted, with one
 * plain line each. Stored as `autonomy`; shown everywhere as "Permissions". Unrestricted is
 * styled as a warning wherever it shows and is chosen only through `useUnrestrictedConfirm`.
 */
export const AUTONOMY: Record<
  AutonomyLevel,
  { label: string; short: string; description: string; icon: LucideIcon; tone: string }
> = {
  read_only: {
    label: "Read-only",
    short: "Read-only",
    description: "Can read and run checks, but never edits files, commits or pushes.",
    icon: Eye,
    tone: "text-chart-1",
  },
  supervised: {
    label: "Supervised",
    short: "Supervised",
    description: "Asks before edits and commands.",
    icon: ShieldAlert,
    tone: "text-chart-2",
  },
  auto: {
    label: "Auto",
    short: "Auto",
    description: "Works freely in its worktree and asks only for risky actions.",
    icon: ShieldCheck,
    tone: "text-status-done",
  },
  full: {
    label: "Full",
    short: "Full",
    description:
      "Works in the local workspace without asking, and runs its own repo's issue and PR writes and lease force-pushes of unprotected branches. The dangerous set still asks.",
    icon: ShieldOff,
    tone: "text-status-waiting",
  },
  unrestricted: {
    label: "Unrestricted",
    short: "Unrestricted",
    description:
      "Never asks, subagents included: also runs what Full asks about (writes outside the worktree, force pushes, publishing, deploying), anywhere on this machine. Still refuses CodeDen's own credentials, agent logins and allow-lists, and secrets files.",
    icon: ShieldX,
    tone: "text-status-failed",
  },
};

/** The ladder in order, least to most permissive. */
export const AUTONOMY_LEVELS: AutonomyLevel[] = [
  "read_only",
  "supervised",
  "auto",
  "full",
  "unrestricted",
];

/** True for the levels above Full, which the UI shows as a danger. */
export function isUnrestricted(level: AutonomyLevel): boolean {
  return level === "unrestricted";
}

/**
 * Whether a provider can run the `read_only` level (`capabilities.readOnly`). Unknown
 * providers (not connected) are treated as able to, the server checks again at start.
 */
export function supportsReadOnly(provider: ProviderInfo | undefined): boolean {
  return provider ? provider.capabilities.readOnly === true : true;
}

export function AutonomyBadge({ level, className }: { level: AutonomyLevel; className?: string }) {
  const a = AUTONOMY[level];
  return (
    <span
      title={`Permissions: ${a.description}`}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-md border border-border/80 px-2 text-2xs text-muted-foreground",
        level === "unrestricted" && "border-destructive/50 bg-destructive/10 text-destructive",
        className,
      )}
    >
      <a.icon className={cn("size-3", a.tone)} />
      {a.short}
    </span>
  );
}
