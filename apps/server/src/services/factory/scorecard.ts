import type {
  FactoryItem,
  FactoryItemCost,
  FactoryModelScoreRow,
  FactoryModelScores,
  FactoryScorecard,
  FactoryScorecardRow,
  ScorecardAgent,
  ScorecardDays,
} from "@codeden/contracts";
import type { FactoryContext } from "./context";
import { itemCosts } from "./item-cost";
import { isInfraFailure } from "./recover";
import { median, revertedAt } from "./stats";

/**
 * The factory scorecard (§10.1, Visibility): first-pass merges, revise rounds, reverts, cost and
 * time to merge by builder and by reviewer (provider and model), and by the two together, over
 * the work that finished in a window. Read on demand, never part of `FactoryStatus`.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const round = (n: number) => Math.round(n * 10_000) / 10_000;

/** What the scorecard needs besides the items: each session's model and each item's cost. */
export interface ScorecardFacts {
  /** The model each session ran (null: the provider's default), by session id. */
  models: ReadonlyMap<string, string | null>;
  /** What each item cost, by item id (`itemCosts`). */
  costs: ReadonlyMap<string, FactoryItemCost>;
}

type Outcome = "merged" | "failed";

/**
 * How the item finished in the window, or null when it doesn't count: the factory's own reverts,
 * work without a builder, and anything that neither merged in the window nor failed in it
 * because of its own work (infrastructure failures go back by themselves; rejected, escalated,
 * ignored and unfinished work isn't a result).
 */
export function scorecardOutcome(item: FactoryItem, since: number, now: number): Outcome | null {
  if (item.source === "revert" || !item.builderProvider) return null;
  const inWindow = (at: string | null) => {
    if (!at) return false;
    const t = Date.parse(at);
    return t >= since && t <= now;
  };
  if (inWindow(item.mergedAt)) return "merged";
  if (item.mergedAt === null && item.stage === "failed" && !isInfraFailure(item)) {
    return inWindow(item.finishedAt) ? "failed" : null;
  }
  return null;
}

function agent(
  provider: string | null,
  sessionId: string | null,
  models: ScorecardFacts["models"],
): ScorecardAgent | null {
  if (!provider) return null;
  return { provider, model: (sessionId ? models.get(sessionId) : null) ?? null };
}

interface Tally {
  key: string;
  builder: ScorecardAgent | null;
  reviewer: ScorecardAgent | null;
  merged: number;
  failed: number;
  firstPass: number;
  reviseRounds: number;
  reverted: number;
  durations: number[];
  costUsd: number;
  estimatedUsd: number;
  unpricedTurns: number;
  apiEquivalent: boolean;
  spotChecked: number;
  spotProblems: number;
}

function add(
  rows: Map<string, Tally>,
  group: Pick<Tally, "builder" | "reviewer">,
  item: FactoryItem,
  outcome: Outcome,
  cost: FactoryItemCost | undefined,
): void {
  const key = JSON.stringify([group.builder, group.reviewer]);
  let row = rows.get(key);
  if (!row) {
    row = {
      key,
      ...group,
      merged: 0,
      failed: 0,
      firstPass: 0,
      reviseRounds: 0,
      reverted: 0,
      durations: [],
      costUsd: 0,
      estimatedUsd: 0,
      unpricedTurns: 0,
      apiEquivalent: false,
      spotChecked: 0,
      spotProblems: 0,
    };
    rows.set(key, row);
  }
  row.reviseRounds += item.attempts;
  if (outcome === "merged") {
    const reverted = revertedAt(item) !== null;
    // What a person found when they spot-checked the merge (`spot-checks.ts`).
    const spot = item.spotCheck?.state;
    if (spot === "looks_good" || spot === "problem") row.spotChecked++;
    if (spot === "problem") row.spotProblems++;
    row.merged++;
    // A merge reverted before its revise round (older items, `stage: reverted`) wasn't a pass.
    if (item.attempts === 0 && !reverted) row.firstPass++;
    if (reverted) row.reverted++;
    row.durations.push(
      Math.max(0, Date.parse(item.mergedAt as string) - Date.parse(item.createdAt)),
    );
  } else {
    row.failed++;
  }
  if (cost) {
    row.costUsd += cost.usd;
    row.estimatedUsd += cost.estimatedUsd;
    row.unpricedTurns += cost.unpricedTurns;
    row.apiEquivalent ||= cost.apiEquivalent;
  }
}

function toRow(t: Tally): FactoryScorecardRow {
  const costUsd = round(t.costUsd);
  return {
    key: t.key,
    builder: t.builder,
    reviewer: t.reviewer,
    finished: t.merged + t.failed,
    merged: t.merged,
    failed: t.failed,
    firstPass: t.firstPass,
    reviseRounds: t.reviseRounds,
    reverted: t.reverted,
    medianMergeMs: median(t.durations),
    costUsd,
    costPerMergeUsd: t.merged > 0 ? round(t.costUsd / t.merged) : null,
    estimatedUsd: round(t.estimatedUsd),
    unpricedTurns: t.unpricedTurns,
    apiEquivalent: t.apiEquivalent,
    spotChecked: t.spotChecked,
    spotProblems: t.spotProblems,
  };
}

/** Most finished work first, then most merges, then by key (code units) so the order is stable. */
function sorted(rows: Map<string, Tally>): FactoryScorecardRow[] {
  const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...rows.values()]
    .map(toRow)
    .sort((a, b) => b.finished - a.finished || b.merged - a.merged || byKey(a.key, b.key));
}

/**
 * The scorecard over `items` (the project's, any stage) for the `days` before `now`. Each item
 * counts for the builder and reviewer of its last attempt, with that session's model.
 */
export function scorecard(
  projectId: string,
  items: FactoryItem[],
  facts: ScorecardFacts,
  now: Date,
  days: ScorecardDays,
): FactoryScorecard {
  const end = now.getTime();
  const since = end - days * DAY_MS;
  const builders = new Map<string, Tally>();
  const reviewers = new Map<string, Tally>();
  const pairs = new Map<string, Tally>();
  let finished = 0;
  for (const item of items) {
    const outcome = scorecardOutcome(item, since, end);
    if (!outcome) continue;
    finished++;
    const builder = agent(item.builderProvider, item.builderSessionId, facts.models);
    const reviewer = agent(item.reviewerProvider, item.reviewerSessionId, facts.models);
    const cost = facts.costs.get(item.id);
    add(builders, { builder, reviewer: null }, item, outcome, cost);
    add(reviewers, { builder: null, reviewer }, item, outcome, cost);
    add(pairs, { builder, reviewer }, item, outcome, cost);
  }
  return {
    projectId,
    days,
    since: new Date(since).toISOString(),
    finished,
    builders: sorted(builders),
    reviewers: sorted(reviewers),
    pairs: sorted(pairs),
  };
}

/**
 * `GET /api/projects/:id/factory/scorecard`: the project's items, the models of the counted
 * items' builder and reviewer sessions (looked up by id, archived or not, however many sessions
 * the project has had since) and what the counted items cost, from one ledger read.
 */
export async function buildScorecard(
  ctx: Pick<FactoryContext, "projects" | "now" | "store" | "repo" | "usage" | "sessions">,
  projectId: string,
  days: ScorecardDays,
): Promise<FactoryScorecard> {
  const project = ctx.projects.get(projectId);
  const now = ctx.now();
  const end = now.getTime();
  const since = end - days * DAY_MS;
  const counted = ctx.store
    .items(projectId)
    .filter((i) => scorecardOutcome(i, since, end) !== null);
  const models = ctx.repo.modelsOf(
    counted.flatMap((i) => [i.builderSessionId, i.reviewerSessionId].filter((id) => id !== null)),
  );
  const costs = await itemCosts(ctx, projectId, project.factoryLimits, counted);
  return scorecard(projectId, counted, { models, costs }, now, days);
}

interface ModelTally {
  agent: ScorecardAgent | null;
  accepted: number;
  sentBack: number;
  failed: number;
  reviseRounds: number;
  projectIds: Set<string>;
}

function modelTally(rows: Map<string, ModelTally>, agent: ScorecardAgent | null): ModelTally {
  const key = JSON.stringify(agent);
  let row = rows.get(key);
  if (!row) {
    row = { agent, accepted: 0, sentBack: 0, failed: 0, reviseRounds: 0, projectIds: new Set() };
    rows.set(key, row);
  }
  return row;
}

/** The models projects currently choose as builders and as reviewers, seed rows for `modelScores`. */
export interface ModelScoreChoices {
  builders: Array<{ agent: ScorecardAgent; projectId: string }>;
  reviewers: Array<{ agent: ScorecardAgent; projectId: string }>;
}

/**
 * The Control page's model scores (#35): the scorecard's outcomes over `items` from every
 * project, builder and reviewer kept separate, with no second tracking pipeline — the same
 * `scorecardOutcome`, models and revise rounds the per-project scorecard counts. Accepted
 * merges needed no revise round and were not reverted; sent back merges merged only after
 * revise rounds or were reverted; failed is failed as the scorecard counts it. `choices`
 * seeds a row for each model a project's settings currently choose, so one with no finished
 * work in the window is present with `finished` 0 (no data), not absent or read as a row of
 * work with no failures.
 *
 * `resolveModel` canonicalizes a model id through the provider's catalog (an alias and the
 * full id it runs are one model). It is applied to both sides — the model a session reported
 * and the model a project's settings choose — so alias variants of one model never split
 * into two rows or duplicate a choice as a no-data row. The default leaves ids as reported.
 */
export function modelScores(
  items: FactoryItem[],
  models: ReadonlyMap<string, string | null>,
  now: Date,
  days: ScorecardDays,
  choices: ModelScoreChoices = { builders: [], reviewers: [] },
  resolveModel: (provider: string, model: string | null) => string | null = (_provider, model) =>
    model,
): FactoryModelScores {
  const end = now.getTime();
  const since = end - days * DAY_MS;
  const canonical = (a: ScorecardAgent | null): ScorecardAgent | null =>
    a ? { ...a, model: resolveModel(a.provider, a.model) } : a;
  const builders = new Map<string, ModelTally>();
  const reviewers = new Map<string, ModelTally>();
  for (const c of choices.builders)
    modelTally(builders, canonical(c.agent)).projectIds.add(c.projectId);
  for (const c of choices.reviewers)
    modelTally(reviewers, canonical(c.agent)).projectIds.add(c.projectId);
  let finished = 0;
  for (const item of items) {
    const outcome = scorecardOutcome(item, since, end);
    if (!outcome) continue;
    finished++;
    const rows = [
      modelTally(builders, canonical(agent(item.builderProvider, item.builderSessionId, models))),
      modelTally(
        reviewers,
        canonical(agent(item.reviewerProvider, item.reviewerSessionId, models)),
      ),
    ];
    for (const row of rows) {
      row.reviseRounds += item.attempts;
      row.projectIds.add(item.projectId);
      if (outcome === "failed") row.failed++;
      else if (item.attempts === 0 && revertedAt(item) === null) row.accepted++;
      else row.sentBack++;
    }
  }
  const toRows = (rows: Map<string, ModelTally>): FactoryModelScoreRow[] =>
    [...rows.values()]
      .map((r) => ({
        agent: r.agent,
        finished: r.accepted + r.sentBack + r.failed,
        accepted: r.accepted,
        sentBack: r.sentBack,
        failed: r.failed,
        reviseRounds: r.reviseRounds,
        projectIds: [...r.projectIds].sort(),
      }))
      .sort((a, b) => {
        const ka = JSON.stringify(a.agent);
        const kb = JSON.stringify(b.agent);
        return (
          b.finished - a.finished || b.accepted - a.accepted || (ka < kb ? -1 : ka > kb ? 1 : 0)
        );
      });
  return {
    days,
    since: new Date(since).toISOString(),
    finished,
    builders: toRows(builders),
    reviewers: toRows(reviewers),
  };
}

/**
 * `GET /api/factory/model-scores`: every non-archived project's counted items and the models
 * of their builder and reviewer sessions (looked up by id, as `buildScorecard`), plus the
 * builder and reviewer models each project's saved tuning currently chooses — the primary
 * choice and the fallback models new work may start on — so a chosen model with no finished
 * work in the window still has a row to read as no data. Archived projects are excluded, as
 * they are from the snapshot the Control page reads its project names from: their ids would
 * otherwise surface with no name to show.
 */
export function buildModelScores(
  ctx: Pick<FactoryContext, "projects" | "now" | "store" | "repo" | "sessions">,
  days: ScorecardDays,
): FactoryModelScores {
  const projects = ctx.projects.list();
  const now = ctx.now();
  const end = now.getTime();
  const since = end - days * DAY_MS;
  const counted: FactoryItem[] = [];
  const choices: ModelScoreChoices = { builders: [], reviewers: [] };
  for (const project of projects) {
    counted.push(
      ...ctx.store.items(project.id).filter((i) => scorecardOutcome(i, since, end) !== null),
    );
    const tuning = ctx.store.loop(project.id)?.tuning;
    if (!tuning) continue;
    const builder = (agentFields: ScorecardAgent) =>
      choices.builders.push({ agent: agentFields, projectId: project.id });
    const reviewer = (agentFields: ScorecardAgent) =>
      choices.reviewers.push({ agent: agentFields, projectId: project.id });
    if (tuning.builderProvider !== "auto" && tuning.builderProvider !== "measured")
      builder({ provider: tuning.builderProvider, model: tuning.builderModel });
    if (tuning.docsBuilderProvider)
      builder({ provider: tuning.docsBuilderProvider, model: tuning.docsBuilderModel });
    for (const m of tuning.builderModels) builder({ provider: m.provider, model: m.model });
    if (tuning.reviewerProvider !== "auto" && tuning.reviewerProvider !== "measured")
      reviewer({ provider: tuning.reviewerProvider, model: tuning.reviewerModel });
    for (const m of tuning.reviewerModels) reviewer({ provider: m.provider, model: m.model });
  }
  const models = ctx.repo.modelsOf(
    counted.flatMap((i) => [i.builderSessionId, i.reviewerSessionId].filter((id) => id !== null)),
  );
  // One model, whichever id names it: a catalog entry's alias and the full id it runs
  // (`opus` and `claude-opus-4-5`) canonicalize to the full id, on the session side and the
  // choice side alike (`modelScores`), so the variants never split into two rows.
  const catalogs = new Map<string, ReturnType<FactoryContext["sessions"]["models"]>>();
  const resolveModel = (provider: string, model: string | null): string | null => {
    if (!model) return model;
    let list = catalogs.get(provider);
    if (!list) {
      list = ctx.sessions.models(provider);
      catalogs.set(provider, list);
    }
    const entry = list.find((m) => m.id === model) ?? list.find((m) => m.resolvedId === model);
    return entry ? (entry.resolvedId ?? entry.id) : model;
  };
  return modelScores(counted, models, now, days, choices, resolveModel);
}
