import { splitQualifiedModelId } from "@codeden/contracts";

/**
 * Pure task router (#567/#575): turns a task kind into an ordered model choice using the
 * configured routing rules and, when enabled, measured outcomes. No inference, no network, no
 * database — the caller passes the data the scorecard already reads.
 *
 * Filtering order (a candidate is dropped before scores are read):
 * 1. project data policy (a may-train model in a project that blocks training)
 * 2. provider/model health (benched by the health registry)
 * 3. per-model limits / unavailable
 * 4. read-only capability for a role that must run read-only
 *
 * Ordering:
 * 1. explicit task-routing rules for the task (in rule order)
 * 2. measured outcomes (last 30 days, small samples ranked last) — only when source is "measured"
 * 3. the role default
 */

/** Minimum finished work before a measured outcome is trusted to rank a model. */
export const SMALL_SAMPLE_FINISHED = 3;

/** A model the router may pick. */
export interface TaskRouteCandidate {
  provider: string;
  model: string;
  /** True when this model may train (blocked for a project that blocks training). */
  mayTrain: boolean;
  /** Benched by the model-health registry. */
  benched: boolean;
  /** At a usage/limit cap or otherwise unavailable right now. */
  limited: boolean;
  /** The provider can enforce read-only mode. */
  supportsReadOnly: boolean;
}

/** Measured outcome of a model in a role (from the scorecard store). */
export interface TaskRouteOutcome {
  provider: string;
  /** The model id as the scorecard records it (null = provider default). */
  model: string | null;
  /** Finished work in the window (merged + failed because of its own work). */
  finished: number;
  /** Merged in the window. */
  merged: number;
  /** Failed in the window because of its own work. */
  failed: number;
  /** Merged without a revise round and not reverted. */
  firstPass: number;
  /** Merges reverted because CI on the default branch failed after them. */
  reverted: number;
}

export type TaskRouteSource = "rule" | "measured" | "default";

export interface TaskRouteResult {
  provider: string;
  model: string | null;
  source: TaskRouteSource;
  /** Why this model was picked (shown in the UI / notices). */
  reason: string;
}

export interface TaskRouteInput {
  /** Task kind: a factory work type (`bug`/`feature`/`docs`) or a routing task. */
  task: string;
  settings: {
    enabled: boolean;
    source: "rules" | "measured";
    rules: readonly { task: string; model?: string; maxInputTokens?: number }[];
  };
  /** Models to choose from. */
  candidates: readonly TaskRouteCandidate[];
  /** Measured outcomes for this role (same store as the scorecard reads). */
  outcomes: readonly TaskRouteOutcome[];
  /** The role's default choice. */
  roleDefault: { provider: string; model: string | null } | null;
  /** The project blocks models that may train. */
  blocksTraining: boolean;
  /** The role must run read-only (reviewer); requires a provider that supports it. */
  requireReadOnly: boolean;
  /** Request size, for rule `maxInputTokens` filtering. */
  inputTokens?: number;
}

function candidateKey(provider: string, model: string): string {
  return `${provider}\0${model}`;
}

/** The measured outcome for a candidate (exact model match; provider-default outcome as fallback). */
function outcomeFor(
  outcomes: readonly TaskRouteOutcome[],
  c: TaskRouteCandidate,
): TaskRouteOutcome | null {
  const exact = outcomes.find((o) => o.provider === c.provider && o.model === c.model);
  if (exact) return exact;
  // A null-model outcome records the provider's default model; use it when no exact match exists.
  const byProvider = outcomes.find((o) => o.provider === c.provider && o.model === null);
  return byProvider ?? null;
}

/** Clean-accept rate: first pass (no revise round, not reverted) over finished work. */
function acceptedRate(o: TaskRouteOutcome): number {
  return o.finished > 0 ? o.firstPass / o.finished : 0;
}

function mergedRate(o: TaskRouteOutcome): number {
  return o.finished > 0 ? o.merged / o.finished : 0;
}

function isSmallSample(o: TaskRouteOutcome): boolean {
  return o.finished < SMALL_SAMPLE_FINISHED;
}

function rankMeasured(
  candidates: readonly TaskRouteCandidate[],
  outcomes: readonly TaskRouteOutcome[],
): TaskRouteCandidate[] {
  const withScore = candidates.map((c) => {
    const o = outcomeFor(outcomes, c);
    return { c, o };
  });
  const scored = withScore.filter(
    (x): x is { c: TaskRouteCandidate; o: TaskRouteOutcome } => x.o !== null && x.o.finished > 0,
  );
  const unscored = withScore.filter((x) => !x.o || x.o.finished <= 0).map((x) => x.c);

  const large = scored.filter((x) => !isSmallSample(x.o));
  const small = scored.filter((x) => isSmallSample(x.o));

  const byScore = (
    a: { c: TaskRouteCandidate; o: TaskRouteOutcome },
    b: { c: TaskRouteCandidate; o: TaskRouteOutcome },
  ) => {
    // Higher clean-accept rate first, then higher merge rate, then more evidence, then fewer reverts.
    const ar = acceptedRate(b.o) - acceptedRate(a.o);
    if (ar !== 0) return ar;
    const mr = mergedRate(b.o) - mergedRate(a.o);
    if (mr !== 0) return mr;
    const n = b.o.finished - a.o.finished;
    if (n !== 0) return n;
    return a.o.reverted - b.o.reverted;
  };

  large.sort(byScore);
  small.sort(byScore);

  return [...large.map((x) => x.c), ...small.map((x) => x.c), ...unscored];
}

function parseRuleModel(model: string): { provider: string; model: string } | null {
  const ref = splitQualifiedModelId(model);
  if (!ref) return null;
  return { provider: ref.provider, model: ref.model };
}

export function matchesTask(ruleTask: string, task: string): boolean {
  if (ruleTask === task) return true;
  // Friendly aliases so rules written with routing-task names match factory work types.
  if (task === "bug" && ruleTask === "debug") return true;
  if (task === "feature" && ruleTask === "architecture") return true;
  if (task === "docs" && (ruleTask === "summarize" || ruleTask === "explain")) return true;
  return false;
}

/**
 * Pick a model for `task`. Returns null when no candidate passes the filters (the caller
 * falls back to its own default/availability logic).
 */
export function resolveTaskRoute(input: TaskRouteInput): TaskRouteResult | null {
  const {
    task,
    settings,
    candidates,
    outcomes,
    roleDefault,
    blocksTraining,
    requireReadOnly,
    inputTokens,
  } = input;

  // 1-4. Filter in the order the spec states.
  const eligible = candidates.filter((c) => {
    if (blocksTraining && c.mayTrain) return false;
    if (c.benched) return false;
    if (c.limited) return false;
    if (requireReadOnly && !c.supportsReadOnly) return false;
    return true;
  });

  const byKey = new Map(eligible.map((c) => [candidateKey(c.provider, c.model), c] as const));

  // 1. Explicit taskRouting rules first (in rule order).
  for (const rule of settings.rules) {
    if (!matchesTask(rule.task, task)) continue;
    if (
      rule.maxInputTokens !== undefined &&
      inputTokens !== undefined &&
      inputTokens > rule.maxInputTokens
    )
      continue;
    if (!rule.model) continue;
    const ref = parseRuleModel(rule.model);
    if (!ref) continue;
    const key = candidateKey(ref.provider, ref.model);
    const c = byKey.get(key);
    if (!c) continue;
    return {
      provider: c.provider,
      model: c.model,
      source: "rule",
      reason: `rule for ${task} task`,
    };
  }

  // 2. Measured outcomes (only when source is "measured").
  if (settings.source === "measured") {
    const ranked = rankMeasured(eligible, outcomes);
    const best = ranked.find((c) => {
      const o = outcomeFor(outcomes, c);
      return o !== null && o.finished > 0;
    });
    if (best) {
      const o = outcomeFor(outcomes, best);
      const sample = o && isSmallSample(o) ? "small sample" : "measured";
      const rate = o ? Math.round(acceptedRate(o) * 100) : 0;
      return {
        provider: best.provider,
        model: best.model,
        source: "measured",
        reason: `${sample}: ${rate}% accepted for ${task} work (${o?.finished ?? 0} finished)`,
      };
    }
  }

  // 3. Role default (if it is eligible).
  if (roleDefault) {
    if (roleDefault.model) {
      const key = candidateKey(roleDefault.provider, roleDefault.model);
      const c = byKey.get(key);
      if (c) {
        return { provider: c.provider, model: c.model, source: "default", reason: "role default" };
      }
    } else {
      // Default is provider-only: pick the first eligible candidate on that provider.
      const c = eligible.find((e) => e.provider === roleDefault.provider);
      if (c) {
        return { provider: c.provider, model: c.model, source: "default", reason: "role default" };
      }
    }
  }

  // Fallback: first eligible candidate (deterministic).
  const first = eligible[0];
  if (first) {
    return {
      provider: first.provider,
      model: first.model,
      source: "default",
      reason: "default (no rule or measured data)",
    };
  }

  // Nothing eligible at all.
  return null;
}

/**
 * Convenience: map a factory work type to the task-routing task kind used in rules.
 * Factory work types are already valid task kinds ("bug","feature","docs").
 */
export function taskKindForWorkType(type: "bug" | "feature" | "docs" | null | undefined): string {
  return type ?? "feature";
}
