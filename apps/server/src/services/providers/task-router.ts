import {
  type FactoryModelScoreRow,
  type ProviderInfo,
  splitQualifiedModelId,
  type TaskRoutingSettings,
  type TaskRoutingTask,
} from "@codeden/contracts";
import { modelTrainingOf } from "./model-data-policy";

/**
 * The pure task router: turns a task kind into an ordered list of model candidates, reading
 * only what it is given. No inference, no network, no clock but the caller's `now` — the
 * later slices that apply an Auto choice call this and record the resolved model like any
 * explicit one.
 *
 * Filtering, in order, before any score is read: the project's may-train block (#10), model
 * health (#80, a benched model is skipped), per-model usage limits (keyed like a role
 * fallback's `limited` map), and the role's `read_only` capability gate. Ordering: explicit
 * `taskRouting` rules first (saved order), then — when `source` is `measured` — each model's
 * measured 30-day outcomes (the scorecard's Accepted / Sent back / Failed rows), small
 * samples labelled and ranked last, then the role default. A model with no finished work in
 * the window ranks below one with a measured record, and above nothing: it falls through to
 * the role default.
 */

/** A model a task could run on: a provider and its model (null: the provider's default). */
export interface TaskRouterCandidate {
  provider: string;
  model: string | null;
}

/** The health registry's read side (`ModelHealth` satisfies it); absent: nothing is benched. */
export interface TaskRouterHealth {
  /** Whether the target is skipped right now (benched, or awaiting its restart probe). */
  isBenched(target: TaskRouterCandidate): boolean;
}

/** A role that asks the router: which measured list ranks it, and which capability gates. */
export type TaskRouterRole = "builder" | "reviewer";

/** One ordered candidate, with where it came from and why, in words for a notice. */
export interface TaskRouterPick {
  provider: string;
  model: string | null;
  /** Where the pick came from: an explicit rule, a measured outcome, or the role default. */
  source: "rules" | "measured" | "default";
  /** Why the pick, in words for a notice ("Auto (measured): …"). */
  why: string;
  /** Measured picks: the row's finished work in the window. */
  finished?: number;
  /** Measured picks: the row's accepted work. */
  accepted?: number;
  /** Measured picks: too little finished work in the window to rank the rate on. */
  smallSample?: boolean;
}

export interface TaskRouterInput {
  /** The kind of task to route. */
  task: TaskRoutingTask;
  /** The role asking. */
  role: TaskRouterRole;
  /** The saved `providers.taskRouting`. Off: nothing routes, and the list is empty. */
  settings: TaskRoutingSettings;
  /** The providers as the runner reports them (capabilities and model lists). */
  providers: readonly ProviderInfo[];
  /** The project blocks models that may train on its private content (#10). */
  blocksTraining?: boolean;
  /** Per-model health. */
  health?: TaskRouterHealth;
  /**
   * Targets that hit a usage limit, keyed like a role fallback's `limited` map
   * (`modelLimitKey`: `provider::model`, a bare provider id covering all of its models),
   * with when each resets; a limit still ahead at `now` skips its target.
   */
  limited?: Readonly<Record<string, string>>;
  /** The role's measured outcomes in the window (the scorecard's builders or reviewers list). */
  measured?: readonly FactoryModelScoreRow[];
  /** The role's configured model, where unranked choices fall through. */
  roleDefault?: TaskRouterCandidate | null;
  /** The role runs read-only: only providers that enforce `read_only` natively may serve it. */
  readOnly?: boolean;
  /** The instant the filters judge against; defaults to the process clock. */
  now?: number;
  /** The request's size, against a rule's `maxInputTokens` (a cheap model's context). */
  inputTokens?: number;
}

/** Measured rows with less finished work than this in the window are small samples. */
export const TASK_ROUTING_MIN_SAMPLE = 5;

/** The key a target's usage limit is tracked by (a role fallback's `targetKey` format). */
export function modelLimitKey(target: TaskRouterCandidate): string {
  return target.model ? `${target.provider}::${target.model}` : target.provider;
}

/** Route one task: the ordered picks, best first. Empty when routing is off. */
export function routeTask(input: TaskRouterInput): TaskRouterPick[] {
  if (!input.settings.enabled) return [];
  const picks: TaskRouterPick[] = [];
  for (const rule of input.settings.rules) {
    if (rule.task !== input.task || rule.model === undefined) continue;
    if (
      rule.maxInputTokens !== undefined &&
      input.inputTokens !== undefined &&
      input.inputTokens > rule.maxInputTokens
    )
      continue;
    const target = splitQualifiedModelId(rule.model);
    if (!target) continue;
    const candidate = { provider: target.provider, model: target.model };
    if (!allowed(input, candidate)) continue;
    picks.push({
      ...candidate,
      source: "rules",
      why: `the taskRouting rule for ${rule.task} work`,
    });
  }
  if (input.settings.source === "measured" && input.measured) {
    const rows = input.measured
      .flatMap((row) =>
        row.finished > 0 && row.agent
          ? [
              {
                row,
                candidate: {
                  provider: row.agent.provider,
                  model: row.agent.model,
                } as TaskRouterCandidate,
              },
            ]
          : [],
      )
      .filter(({ candidate }) => allowed(input, candidate))
      .sort(compareMeasured);
    for (const { row, candidate } of rows) {
      const small = row.finished < TASK_ROUTING_MIN_SAMPLE;
      picks.push({
        ...candidate,
        source: "measured",
        why: small
          ? `small sample: ${row.accepted} of ${row.finished} accepted`
          : `${row.accepted} of ${row.finished} finished work accepted`,
        finished: row.finished,
        accepted: row.accepted,
        smallSample: small || undefined,
      });
    }
  }
  const roleDefault = input.roleDefault;
  if (roleDefault && allowed(input, roleDefault)) {
    picks.push({
      ...roleDefault,
      source: "default",
      why: "no rule or measured record; the role default",
    });
  }
  return picks.filter(
    (pick, index, all) =>
      all.findIndex((p) => p.provider === pick.provider && p.model === pick.model) === index,
  );
}

/** Whether a candidate may run at all, before any score is read. A provider the runner
 * doesn't list yet can't be judged and stays allowed — unless the role needs `read_only`,
 * which only a listed provider can prove. */
function allowed(input: TaskRouterInput, candidate: TaskRouterCandidate): boolean {
  const provider = input.providers.find((p) => p.id === candidate.provider);
  if (input.readOnly && provider?.capabilities.readOnly !== true) return false;
  if (input.blocksTraining && modelTrainingOf(provider, candidate.model) === "may-train")
    return false;
  if (input.health?.isBenched(candidate)) return false;
  const until = input.limited?.[modelLimitKey(candidate)] ?? input.limited?.[candidate.provider];
  if (until && Date.parse(until) > (input.now ?? Date.now())) return false;
  return true;
}

/** Measured rows rank by accepted rate, then accepted, then finished work; small samples
 * follow every row with enough of a sample, and equal rows keep a stable order by key. */
function compareMeasured(
  a: { row: FactoryModelScoreRow; candidate: TaskRouterCandidate },
  b: { row: FactoryModelScoreRow; candidate: TaskRouterCandidate },
): number {
  const smallA = a.row.finished < TASK_ROUTING_MIN_SAMPLE;
  const smallB = b.row.finished < TASK_ROUTING_MIN_SAMPLE;
  if (smallA !== smallB) return smallA ? 1 : -1;
  const rateA = a.row.accepted / a.row.finished;
  const rateB = b.row.accepted / b.row.finished;
  if (rateA !== rateB) return rateB - rateA;
  if (a.row.accepted !== b.row.accepted) return b.row.accepted - a.row.accepted;
  if (a.row.finished !== b.row.finished) return b.row.finished - a.row.finished;
  const keyA = modelLimitKey(a.candidate);
  const keyB = modelLimitKey(b.candidate);
  return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
}
