import type {
  GoalUserState,
  Project,
  ProviderInfo,
  Session,
  SessionGoal,
  Settings,
} from "@codeden/contracts";
import { modelAllowed, modelDisplayName } from "../providers/model-data-policy";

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

/** Preference order of utility providers (`ProviderUtilityService`): the rail the verifier uses. */
const PREFERENCE = ["claude", "codex", "opencode"];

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
 * run on must pass the project's may-train block (`modelAllowed`, the #45 semantics in
 * force: a model known to may train is refused in a blocking project). Candidates are the
 * settings' utility provider first, then the rail's preference order, turned-off providers
 * skipped — the same selection the utility service makes.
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
  const candidates = [chosen, ...PREFERENCE]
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
 * A goal after a user state change (pause, resume, stop): pausing keeps the counters,
 * resuming a paused goal keeps them too, and resuming any other goal (stopped, complete,
 * spent, failed) starts it fresh — new counters from `now`, so the token budget counts
 * from the resume. The goal itself when nothing changes.
 */
export function withGoalState(goal: SessionGoal, state: GoalUserState, now: string): SessionGoal {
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
  // Resume.
  if (goal.state === "active") return goal;
  if (goal.state === "paused") {
    const { pausedReason: _reason, ...rest } = goal;
    return { ...rest, state: "active" };
  }
  const { pausedReason: _reason, lastVerdict: _verdict, ...rest } = goal;
  return { ...rest, state: "active", round: 0, tokensSpent: 0, startedAt: now };
}
