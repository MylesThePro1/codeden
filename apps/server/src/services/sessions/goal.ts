import type {
  GoalUserState,
  Project,
  ProviderInfo,
  Session,
  SessionGoal,
  Settings,
} from "@codeden/contracts";
import { modelAllowed, modelDisplayName } from "../providers/model-data-policy";
import { UTILITY_PREFERENCE } from "../utility";

/**
 * Verified Goal mode (#85): the loop's pure rules — why it skips a session, which utility
 * model may verify for a project under its data policy, and goal state changes made from
 * the session's controls. The loop itself is `goal-loop.ts`.
 */

/** Why the goal loop doesn't verify after a turn of this session, or null when it does. */
export function goalSkipReason(session: Session): string | null {
  const goal = session.goal;
  if (session.role !== "agent") return "not an agent session";
  if (!goal) return "no goal";
  if (session.autonomy === "read_only") return "read-only";
  if (session.planMode) return "planning";
  if (session.worktreeRemovedAt || session.archivedAt) return "no worktree";
  return null;
}

export interface VerifierGate {
  /** Admits a candidate provider/model, exactly as `ProviderUtilityService.run` is gated. */
  gate: (providerId: string, model: string | null) => boolean;
  /** The first candidate the verifier would call (its provider and model), or null when none may. */
  first: { providerId: string; model: string | null } | null;
  /** The name of the first candidate, for a refusal message. */
  firstName: string;
}

/**
 * The data-policy gate at verify time (#85): the utility provider/model the verifier would
 * run on must pass the project's data policy (`modelAllowed`: refused in a blocking
 * project, allowed where the owner opted in to open/free models, #81). Candidates are the
 * settings' utility provider first, then the rail's preference order (`UTILITY_PREFERENCE`,
 * the one list `ProviderUtilityService` uses), turned-off providers skipped — the same
 * selection the utility service makes.
 */
export function verifierGate(
  settings: Settings,
  providers: ProviderInfo[],
  project: Project | null | undefined,
): VerifierGate {
  const { utilityModel, providers: providerSettings } = settings;
  const byId = new Map(providers.map((p) => [p.id, p]));
  const available = providers
    .map((p) => p.id)
    .filter((id) => !providerSettings.disabled.includes(id));
  const chosen = utilityModel.provider === "auto" ? null : utilityModel.provider;
  const candidates = [chosen, ...UTILITY_PREFERENCE]
    .filter((id, i, all): id is string => !!id && available.includes(id) && all.indexOf(id) === i)
    .map((providerId) => ({
      providerId,
      model: providerId === chosen ? (utilityModel.model ?? null) : null,
    }));
  const gate = (providerId: string, model: string | null): boolean =>
    modelAllowed(project, byId.get(providerId), model);
  const first = candidates.find((c) => gate(c.providerId, c.model)) ?? null;
  const head = candidates[0];
  return {
    gate,
    first,
    firstName: head ? modelDisplayName(byId.get(head.providerId), head.model) : "the utility model",
  };
}

/**
 * Goal states a resume (`goalState: "active"`) must refuse: the goal already ended, and
 * resurrecting it would hand it fresh rounds and budget. Setting a NEW goal
 * (`UpdateSessionRequest.goal`) is the way to start over, deliberately.
 */
export const TERMINAL_GOAL_STATES: readonly SessionGoal["state"][] = [
  "complete",
  "budget_spent",
  "failed",
];

/**
 * A goal after a user state change (pause, resume, stop). Counters are never reset by a
 * state change: pausing, stopping and resuming a paused or stopped goal all keep the
 * round, the token spend and `startedAt`, so a resumed goal stays bounded by its
 * original caps for its whole lifetime. Resuming a terminal goal (complete, spent,
 * failed) is refused by the caller (`TERMINAL_GOAL_STATES`); defensively, this pure
 * helper leaves such a goal unchanged. The goal itself when nothing changes.
 */
export function withGoalState(goal: SessionGoal, state: GoalUserState): SessionGoal {
  if (state === "paused") {
    return goal.state === "paused" && goal.pausedReason === "user"
      ? goal
      : { ...goal, state, pausedReason: "user" as const };
  }
  if (state === "stopped") {
    if (goal.state === "stopped") return goal;
    const { pausedReason: _reason, ...rest } = goal;
    return { ...rest, state };
  }
  // Resume: only a paused or stopped goal, counters preserved.
  if (goal.state === "paused" || goal.state === "stopped") {
    const { pausedReason: _reason, ...rest } = goal;
    return { ...rest, state: "active" };
  }
  return goal;
}
