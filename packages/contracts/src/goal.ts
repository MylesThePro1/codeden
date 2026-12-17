import { z } from "zod";
import { Timestamp } from "./common";

/**
 * Verified Goal mode (#85): a checkable objective attached to an agent session. When a turn
 * ends while the goal is active, CodeDen asks the utility model to judge the objective
 * against evidence only — the turn's changed files, the latest project-check results and
 * the open todos — never the agent's prose or plans. Not met: CodeDen sends the verifier's
 * next step as its own message for another round. Met: the goal completes, but only
 * fail-closed (see `verdictBlockedByEvidence`). Hard caps stop the loop: a token budget
 * counted from the usage ledger (every agent turn's tokens since the goal was set — work
 * and goal turns alike, goal turns tagged by turn kind for reporting; verifier one-shots
 * are utility jobs like titles and follow-ups, which providers do not price into the
 * ledger, and their spend is bounded by the round cap: one verify per round, fail-closed
 * whenever the verifier gives no usable verdict), a maximum number of rounds, and the
 * factory daily budget in factory sessions. An open approval or question pauses the loop
 * until a person answers: a goal never answers its own approvals.
 */

/** Most automatic goal rounds a session may keep going for. */
export const MAX_GOAL_ROUNDS = 50;
/** Automatic rounds when none is chosen. */
export const DEFAULT_GOAL_MAX_ROUNDS = 5;
/** Token budget when none is chosen (agent-turn tokens from the usage ledger). */
export const DEFAULT_GOAL_TOKEN_BUDGET = 250_000;
/** Longest goal token budget the API accepts. */
export const MAX_GOAL_TOKEN_BUDGET = 10_000_000;
/** Longest objective the API accepts. */
export const GOAL_OBJECTIVE_MAX = 4_000;

/** How many automatic rounds a goal may run. */
export const GoalRounds = z.int().min(1).max(MAX_GOAL_ROUNDS);
export type GoalRounds = z.infer<typeof GoalRounds>;

/** A goal's token budget: agent-turn tokens counted from the usage ledger. */
export const GoalTokenBudget = z.int().positive().max(MAX_GOAL_TOKEN_BUDGET);
export type GoalTokenBudget = z.infer<typeof GoalTokenBudget>;

/**
 * A session goal's state:
 * - `active`: the loop verifies after each completed turn.
 * - `paused`: the loop waits (the user paused it, or an approval/question is open).
 * - `verifying`: the verifier is judging the just-finished turn.
 * - `complete`: the verifier passed the objective on evidence.
 * - `budget_spent`: a hard cap (tokens, rounds or the factory daily budget) stopped the loop.
 * - `failed`: the verifier could not judge (no usable answer, or its model is blocked by
 *   the project's data policy).
 * - `stopped`: the user stopped the loop.
 */
export const GoalState = z.enum([
  "active",
  "paused",
  "verifying",
  "complete",
  "budget_spent",
  "failed",
  "stopped",
]);
export type GoalState = z.infer<typeof GoalState>;

/** Why a goal is paused: the user asked, or it waits on an approval or a question. */
export const GoalPauseReason = z.enum(["user", "approval", "question"]);
export type GoalPauseReason = z.infer<typeof GoalPauseReason>;

/**
 * One verifier judgement, as recorded on the goal and its `goal.verified` event: whether
 * the evidence meets the objective, why, and the next step when it does not.
 */
export const GoalVerdict = z.object({
  met: z.boolean(),
  reason: z.string(),
  /** What to do next when the objective is not met; sent to the agent verbatim. */
  nextStep: z.string().optional(),
  /** When the verifier answered. */
  at: Timestamp,
});
export type GoalVerdict = z.infer<typeof GoalVerdict>;

/**
 * The verifier's answer before it is recorded: strict JSON from the utility model, with no
 * timestamp (the server stamps `at`). Anything else — prose included — is not a verdict.
 */
export const GoalVerdictAnswer = z.object({
  met: z.boolean(),
  reason: z.string().min(1),
  nextStep: z.string().min(1).optional(),
});
export type GoalVerdictAnswer = z.infer<typeof GoalVerdictAnswer>;

/** A session's verified goal (#85), stored on the session. */
export const SessionGoal = z.object({
  /** The checkable objective, in the user's words. */
  objective: z.string().trim().min(1).max(GOAL_OBJECTIVE_MAX),
  state: GoalState,
  /** Automatic continue rounds CodeDen has sent for this goal. */
  round: z.int().nonnegative(),
  /** Automatic rounds before the loop stops (`budget_spent`). */
  maxRounds: GoalRounds,
  /** Agent-turn token budget for the goal, counted from the usage ledger since `startedAt`. */
  tokenBudget: GoalTokenBudget,
  /** Agent-turn tokens spent since `startedAt`, as of the last verify (ledger snapshot). */
  tokensSpent: z.int().nonnegative().default(0),
  /** When the goal was set; ledger spend is counted from here. */
  startedAt: Timestamp,
  /** Why the goal is paused; absent unless `state` is `paused`. */
  pausedReason: GoalPauseReason.optional(),
  /** The latest verifier judgement; absent until the first verify. */
  lastVerdict: GoalVerdict.nullable().optional(),
});
export type SessionGoal = z.infer<typeof SessionGoal>;

/** Setting a goal (`StartSessionRequest.goal`, `UpdateSessionRequest.goal`): defaults fill the caps. */
export const SetSessionGoal = z.object({
  objective: z.string().trim().min(1).max(GOAL_OBJECTIVE_MAX),
  /** Agent-turn token budget; default `DEFAULT_GOAL_TOKEN_BUDGET`. */
  tokenBudget: GoalTokenBudget.optional(),
  /** Automatic rounds; default `DEFAULT_GOAL_MAX_ROUNDS`. */
  maxRounds: GoalRounds.optional(),
});
export type SetSessionGoal = z.infer<typeof SetSessionGoal>;

/** The states a user can put a goal in (`UpdateSessionRequest.goalState`): pause, resume, stop. */
export const GoalUserState = z.enum(["active", "paused", "stopped"]);
export type GoalUserState = z.infer<typeof GoalUserState>;

/** `NoticeItem.code` of a goal verify card in the transcript; its `data` is `GoalVerifyData`. */
export const GOAL_VERIFY_NOTICE = "goal_verify";

/** The id of the card for the verify after a turn: one per turn. */
export function goalVerifyItemId(turnId: string): string {
  return `goal-${turnId}`;
}

/** Where a verify ended: another round was sent, the goal completed, a cap stopped it, or it failed. */
export const GoalVerifyOutcome = z.enum([
  "continuing",
  "complete",
  "budget_spent",
  "failed",
  "paused",
]);
export type GoalVerifyOutcome = z.infer<typeof GoalVerifyOutcome>;

/** One project check in a verify card, as the verifier saw it. */
export const GoalCheckEvidence = z.object({
  command: z.string(),
  status: z.string(),
});
export type GoalCheckEvidence = z.infer<typeof GoalCheckEvidence>;

/**
 * `data` of a verify card (`NoticeItem` with `code: GOAL_VERIFY_NOTICE`), added to the turn
 * it follows. The evidence is what the verifier judged: changed files, the latest check
 * results and the open todos — never the agent's prose.
 */
export const GoalVerifyData = z.object({
  outcome: GoalVerifyOutcome,
  round: z.int().nonnegative(),
  maxRounds: GoalRounds,
  tokensSpent: z.int().nonnegative(),
  tokenBudget: GoalTokenBudget,
  changedFiles: z.array(z.string()),
  checks: z.array(GoalCheckEvidence),
  openTodos: z.array(z.string()),
  verdict: GoalVerdict.optional(),
  /** Why the loop stopped or paused (a cap, a data-policy refusal); absent when continuing. */
  reason: z.string().optional(),
});
export type GoalVerifyData = z.infer<typeof GoalVerifyData>;

/** A fresh goal from a set request (`now` is when it was set). */
export function newSessionGoal(req: SetSessionGoal, now: string): SessionGoal {
  return {
    objective: req.objective,
    state: "active",
    round: 0,
    maxRounds: req.maxRounds ?? DEFAULT_GOAL_MAX_ROUNDS,
    tokenBudget: req.tokenBudget ?? DEFAULT_GOAL_TOKEN_BUDGET,
    tokensSpent: 0,
    startedAt: now,
  };
}

/** Evidence the verifier may see about one finished turn (its prompt holds nothing else). */
export interface GoalEvidence {
  /** Files the turn changed, as `path (+additions/-deletions)` diff-stat lines. */
  changedFiles: string[];
  /** The latest project-check results before this turn ended. */
  checks: GoalCheckEvidence[];
  /** Todo texts the agent has not completed. */
  openTodos: string[];
}

/** The verifier's system prompt: evidence only, and a verdict only in the JSON it describes. */
export const GOAL_VERIFIER_SYSTEM = [
  "You verify whether a coding goal's objective is met, judging evidence only.",
  "The evidence is the turn's changed files, the latest project-check results and the open todos. Plans, explanations and confident prose are not evidence and never pass a goal on their own.",
  'Reply with one JSON object only, no other text: {"met": boolean, "reason": string, "nextStep": string}.',
  "`met` is true only when the evidence shows the objective is met. A failed or unfinished check in the evidence means not met. When it is not, `reason` says what the evidence shows is missing and `nextStep` is one concrete next step for the agent. When it is met, omit `nextStep`.",
].join(" ");

/** The verifier's prompt for one turn: the objective and its evidence, nothing else. */
export function goalVerifierPrompt(goal: SessionGoal, evidence: GoalEvidence): string {
  const files =
    evidence.changedFiles.length > 0 ? evidence.changedFiles.join("\n") : "(no files changed)";
  const checks =
    evidence.checks.length > 0
      ? evidence.checks.map((c) => `${c.command}: ${c.status}`).join("\n")
      : "(no project checks ran)";
  const todos =
    evidence.openTodos.length > 0
      ? evidence.openTodos.map((t) => `- ${t}`).join("\n")
      : "(no open todos)";
  return [
    `Objective:\n${goal.objective}`,
    `Changed files this turn:\n${files}`,
    `Latest project checks:\n${checks}`,
    `Open todos:\n${todos}`,
  ].join("\n\n");
}

/** Parse the verifier's answer; null when it is not the strict JSON verdict (prose never passes). */
export function parseGoalVerdict(text: string | null, at: string): GoalVerdict | null {
  if (!text) return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const answer = GoalVerdictAnswer.safeParse(parsed);
  if (!answer.success) return null;
  return {
    met: answer.data.met,
    reason: answer.data.reason,
    ...(answer.data.nextStep ? { nextStep: answer.data.nextStep } : {}),
    at,
  };
}

/**
 * Whether a `met` verdict may stand on this evidence. Completion fails closed — a goal
 * completes only when ALL of these hold: the verifier said `met`; no todo is open; at
 * least one piece of evidence exists (a changed file or a check result); and the latest
 * check run in the evidence set is green, meaning every check in it has status `passed`.
 * Any check that is `failed`, `timed_out`, `cancelled`, `pending` or `running` contradicts
 * completion and cannot be overridden by the verifier's judgement. When no check run is
 * in the evidence set at all, there is no failed-check evidence to contradict it, and
 * changed-file evidence alone can complete the goal. The agent's prose about the turn is
 * never shown to the verifier, so it cannot pass either.
 */
export function verdictBlockedByEvidence(verdict: GoalVerdict, evidence: GoalEvidence): boolean {
  if (!verdict.met) return false;
  if (evidence.openTodos.length > 0) return true;
  if (evidence.checks.some((c) => c.status !== "passed")) return true;
  return evidence.changedFiles.length === 0 && evidence.checks.length === 0;
}

/** The checks in `evidence` that are not green (their `command: status` lines). */
export function failingCheckEvidence(evidence: GoalEvidence): string[] {
  return evidence.checks
    .filter((c) => c.status !== "passed")
    .map((c) => `${c.command}: ${c.status}`);
}

/** The `codeden` message that sends the verifier's next step back to the agent for another round. */
export function goalContinueMessage(
  goal: SessionGoal,
  verdict: GoalVerdict,
  round: number,
  tokensSpent: number,
): string {
  const nextStep = verdict.nextStep?.trim()
    ? verdict.nextStep.trim()
    : "Continue toward the objective.";
  return [
    `CodeDen verified your goal against the evidence of your last turn (round ${round} of ${goal.maxRounds}, ${tokensSpent} of ${goal.tokenBudget} tokens spent) and the objective is not met yet.`,
    `Verifier: ${verdict.reason}`,
    `Next step: ${nextStep}`,
    "Work on that step, then end your turn: CodeDen verifies the evidence again.",
  ].join("\n");
}

/** The card's one-line summary for a verify. */
export function goalCardMessage(data: GoalVerifyData): string {
  switch (data.outcome) {
    case "continuing":
      return `Goal not met yet (round ${data.round} of ${data.maxRounds}); sent the next step to the agent`;
    case "complete":
      return "Goal complete: the evidence verifies the objective";
    case "budget_spent":
      return data.reason ?? "Goal stopped at its budget";
    case "failed":
      return data.reason ?? "Goal verification failed";
    case "paused":
      return data.reason ?? "Goal paused";
  }
}
