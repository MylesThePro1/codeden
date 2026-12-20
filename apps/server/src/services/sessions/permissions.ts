import type {
  AutonomyLevel,
  MessageSender,
  ProviderInfo,
  Role,
  Session,
  StartedBy,
} from "@codeden/contracts";

/** What decides whether a session may run Unrestricted: a session, or a request to start one. */
export interface LevelSubject {
  role: Role;
  startedBy: StartedBy;
  forkedFrom?: Session["forkedFrom"];
  /** A new session's first message, when someone other than the user wrote it. */
  input?: { from?: MessageSender };
}

/**
 * Why a session can't run Unrestricted, or null when it can (§11.2). The orchestrator and PMs
 * are read-only roles and never get it. Any agent session may, whoever started it: the owner
 * opts in to Unrestricted so the factory, PMs and automations work without approvals. Issues
 * from untrusted authors are still kept out by `start_session`'s own trust check.
 */
export function unrestrictedRefused(s: LevelSubject): string | null {
  if (s.role !== "agent") return "The orchestrator and PMs never run Unrestricted";
  return null;
}

/**
 * The level a session runs at: `level`, but Full where Unrestricted is refused. Applied when a
 * session is created and again whenever it is launched, so a row stored with it runs at Full.
 */
export function allowedLevel(level: AutonomyLevel, s: LevelSubject): AutonomyLevel {
  return level === "unrestricted" && unrestrictedRefused(s) ? "full" : level;
}

/**
 * Why a session cannot use a permission level on a provider, or null when it can. The
 * `read_only` level needs a provider that enforces it natively (`capabilities.readOnly`,
 * §11.2); read-only roles (orchestrator, PMs) are read-only on every provider. An unknown
 * provider (the runner is not connected yet) is let through: the provider refuses at start.
 */
export function readOnlyUnsupported(
  role: Role,
  level: AutonomyLevel,
  provider: ProviderInfo | undefined,
): string | null {
  if (level !== "read_only" || role !== "agent" || !provider) return null;
  if (provider.capabilities.readOnly) return null;
  return `${provider.displayName} cannot run sessions with read-only permissions`;
}

/**
 * Why a session cannot use plan mode, or null when it can: agent sessions only, on a provider
 * that reports `capabilities.planMode` (never decided by provider id). An unknown provider
 * (the runner is not connected yet) is let through, as for `read_only`.
 */
export function planModeUnsupported(role: Role, provider: ProviderInfo | undefined): string | null {
  if (role !== "agent") return "Only agent sessions have plan mode";
  if (!provider || provider.capabilities.planMode) return null;
  return `${provider.displayName} has no plan mode`;
}
