import { z } from "zod";
import { Timestamp } from "./common";

/**
 * The Control page income goal (#37): a number the owner is working toward (such as monthly
 * income) and the current figure from a source the owner supplies. CodeDen never invents or
 * scrapes the figure: today the only source is manual entry pasted in by the owner, and a
 * missing or stale figure reads as unknown, never as zero or on-goal. The goal and figure are
 * the owner's to change (owner-only HTTP, no agent tool reaches them); they carry no secret.
 */

/** How often the goal is measured. */
export const IncomePeriod = z.enum(["weekly", "monthly", "quarterly", "yearly"]);
export type IncomePeriod = z.infer<typeof IncomePeriod>;

const DAY_MS = 86_400_000;

/**
 * How long a pasted figure stays current: one period. A figure older than this is stale and
 * reads as unknown until the owner pastes a fresh one.
 */
export const INCOME_STALE_MS: Record<IncomePeriod, number> = {
  weekly: 7 * DAY_MS,
  monthly: 31 * DAY_MS,
  quarterly: 92 * DAY_MS,
  yearly: 366 * DAY_MS,
};

/** The words for a goal's period, for "… per month" headings. */
export function incomePeriodPhrase(period: IncomePeriod): string {
  switch (period) {
    case "weekly":
      return "per week";
    case "monthly":
      return "per month";
    case "quarterly":
      return "per quarter";
    case "yearly":
      return "per year";
  }
}

const Amount = z.number().finite().max(1_000_000_000_000);

/**
 * The stored goal: the target, and the latest figure the owner pasted from their source.
 * `goalAmount` null means no goal is set; `currentAmount`/`updatedAt` null means no figure
 * has been pasted (or it was cleared). Kept in settings (`incomeGoal`), which is non-secret.
 */
export const IncomeGoal = z.object({
  goalAmount: Amount.positive().nullable().default(null),
  period: IncomePeriod.default("monthly"),
  /** Currency code or symbol the owner entered, e.g. `USD` or `$`; null while unset. */
  currency: z.string().trim().min(1).max(16).nullable().default(null),
  /** The only source today: a value the owner pastes in. No live integration reads it. */
  sourceKind: z.literal("manual").default("manual"),
  currentAmount: Amount.nonnegative().nullable().default(null),
  /** What the owner calls their source, e.g. "Manual entry" or a payout account's name. */
  sourceLabel: z.string().trim().min(1).max(80).nullable().default(null),
  /** When the figure was pasted, stamped by the server. Null with no figure. */
  updatedAt: Timestamp.nullable().default(null),
});
export type IncomeGoal = z.infer<typeof IncomeGoal>;

/**
 * Progress toward the goal at a moment in time. `currentAmount`, `remainingAmount` and
 * `percentComplete` are null unless `state` is `known`: a missing or stale figure is unknown,
 * never zero and never on-goal (`reached` stays false).
 */
export const IncomeGoalProgress = z.object({
  state: z.enum(["unset", "unknown", "known"]),
  /** Why the figure is unknown: none pasted yet, or the pasted one went stale. */
  unknownReason: z.enum(["missing", "stale"]).nullable(),
  goalAmount: Amount.positive().nullable(),
  period: IncomePeriod,
  currency: z.string().nullable(),
  currentAmount: Amount.nonnegative().nullable(),
  /** Still to go: zero once the goal is reached. Null while unknown. */
  remainingAmount: Amount.nonnegative().nullable(),
  /** `current / goal * 100`; over 100 past the goal. Null while unknown. */
  percentComplete: z.number().finite().nonnegative().nullable(),
  reached: z.boolean(),
  sourceKind: z.literal("manual"),
  sourceLabel: z.string().nullable(),
  updatedAt: Timestamp.nullable(),
  /** How long a pasted figure stays current for this period. */
  staleAfterMs: z.int().nonnegative(),
  /** When the current figure goes stale; null unless it is known. */
  freshUntil: Timestamp.nullable(),
});
export type IncomeGoalProgress = z.infer<typeof IncomeGoalProgress>;

/** Progress of the stored goal at `now` (ms epoch or a Date). Pure: the scripted source in tests. */
export function incomeGoalProgress(goal: IncomeGoal, now: Date | number): IncomeGoalProgress {
  const nowMs = now instanceof Date ? now.getTime() : now;
  const staleAfterMs = INCOME_STALE_MS[goal.period];
  const base = {
    goalAmount: goal.goalAmount,
    period: goal.period,
    currency: goal.currency,
    sourceKind: goal.sourceKind,
    sourceLabel: goal.sourceLabel,
    updatedAt: goal.updatedAt,
    staleAfterMs,
  };
  if (goal.goalAmount === null) {
    return {
      ...base,
      state: "unset",
      unknownReason: null,
      currentAmount: null,
      remainingAmount: null,
      percentComplete: null,
      reached: false,
      freshUntil: null,
    };
  }
  const updatedMs = goal.updatedAt ? Date.parse(goal.updatedAt) : Number.NaN;
  if (goal.currentAmount === null || !Number.isFinite(updatedMs)) {
    return {
      ...base,
      state: "unknown",
      unknownReason: "missing",
      currentAmount: null,
      remainingAmount: null,
      percentComplete: null,
      reached: false,
      freshUntil: null,
    };
  }
  if (nowMs - updatedMs > staleAfterMs) {
    return {
      ...base,
      state: "unknown",
      unknownReason: "stale",
      currentAmount: null,
      remainingAmount: null,
      percentComplete: null,
      reached: false,
      freshUntil: null,
    };
  }
  const current = goal.currentAmount;
  return {
    ...base,
    state: "known",
    unknownReason: null,
    currentAmount: current,
    remainingAmount: Math.max(0, goal.goalAmount - current),
    percentComplete: (current / goal.goalAmount) * 100,
    reached: current >= goal.goalAmount,
    freshUntil: new Date(updatedMs + staleAfterMs).toISOString(),
  };
}

/** `PUT /api/orchestration/orchestrator/income-goal`: the owner's goal (amount, period, currency). */
export const SetIncomeGoalRequest = z.object({
  goalAmount: Amount.positive(),
  period: IncomePeriod,
  currency: z.string().trim().min(1).max(16),
});
export type SetIncomeGoalRequest = z.infer<typeof SetIncomeGoalRequest>;

/**
 * `POST /api/orchestration/orchestrator/income-goal/figure`: the owner pastes their source's
 * current value. `currentAmount` null clears the figure back to unknown. The server stamps
 * when it was pasted; the owner names the source in `sourceLabel` (defaulting to the last
 * label, then "Manual entry"). No secret travels with this: a pasted value, not a credential.
 */
export const UpdateIncomeFigureRequest = z.object({
  currentAmount: Amount.nonnegative().nullable(),
  sourceLabel: z.string().trim().min(1).max(80).nullable().optional(),
});
export type UpdateIncomeFigureRequest = z.infer<typeof UpdateIncomeFigureRequest>;
