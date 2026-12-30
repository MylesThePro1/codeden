import type {
  FactoryItem,
  FactoryModelScoreRow,
  FactoryTuning,
  ModelInfo,
  ModelRef,
  ModelSpeed,
  Project,
  ProviderInfo,
  ReasoningEffort,
  Session,
} from "@codeden/contracts";
import {
  freeModelBlockReason,
  isNamedOnlyModel,
  mayAutoPick,
  projectBlocksTraining,
} from "@codeden/contracts";
import { errorMessage } from "../errors";
import { projectDefaultProvider } from "../projects/project-config";
import {
  findModel,
  highestEffort,
  modelNeedingProvider,
  resolveModelList,
} from "../providers/model-choice";
import { modelAllowed, modelTrainingOf } from "../providers/model-data-policy";
import {
  matchesTask,
  resolveTaskRoute,
  type TaskRouteCandidate,
  type TaskRouteOutcome,
  taskKindForWorkType,
} from "../providers/task-router";
import { isAbsent, type Unavailable, unavailableText } from "./availability";
import type { FactoryContext } from "./context";
import { trustedIssueLabels } from "./label-trust";
import { modelScores } from "./scorecard";

/**
 * Model routing (§10.1, Provider availability): which provider, model and reasoning effort start
 * a builder or the scout. A builder label rule matching the issue's current labels comes first;
 * then feature and bug builds use `builderProvider`/`builderModel`/`builderEffort` and docs
 * builds the `docsBuilder*` ones when a docs builder is chosen; the scout
 * and its area reviewers use `scoutProvider`/`scoutModel`. Reviewers have their own choice
 * (`reviewer-choice.ts`).
 */

/** The provider and model asked for; `auto`: the project's provider, else the agent role's. */
export interface AgentWanted {
  provider: string;
  /** Null: the provider's default. Applies only to a chosen provider, never to `auto`. */
  model: string | null;
  /** Null or absent: the model's default. Like the model, only with a chosen provider. */
  effort?: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /** More models to try, in order, after the first: a limited one gives way to the next. */
  models?: readonly ModelRef[];
  /** Which of them a new session starts on: they take turns by this number. */
  turn?: number;
  /** The label whose builder rule asked for this routing, when one matched; else null/absent. */
  labelRule?: string | null;
  /** A choice for this very job: what it leaves open isn't filled in from the coding agents'. */
  own?: boolean;
}

/** Where a session starts: `auto` lets the session service pick, as it always has. */
export interface AgentChoice {
  provider: string;
  model: string | null;
  /**
   * The reasoning effort asked for on the chosen provider and model; null: the model's default
   * (always on a fallback provider, and under `auto`). `supportedEffort` drops one the model
   * doesn't offer when the session starts.
   */
  effort: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /** As in `AgentWanted`, while it runs on the provider that was asked for. */
  own?: boolean;
}

/** No provider can take new work: the note to show while it waits. */
export interface AgentWait {
  waiting: string;
}

/** The first builder label rule whose label the work carries (trimmed, case-insensitive). */
export function builderLabelRuleFor(
  labels: readonly string[],
  rules: FactoryTuning["builderLabelRules"],
): FactoryTuning["builderLabelRules"][number] | null {
  const carried = new Set(labels.map((l) => l.trim().toLowerCase()).filter(Boolean));
  return rules.find((r) => carried.has(r.label.trim().toLowerCase())) ?? null;
}

/**
 * Builder label rules as saved is not enough: a rule naming a provider the runner doesn't offer,
 * or a model it doesn't list, is refused at save time (named, with what is offered), like the
 * fallback model lists. Each rule's model is resolved to the full id the runner lists. With no
 * providers loaded the rules pass unchanged: there is nothing to judge them against yet.
 */
export function resolveLabelRules(
  providers: readonly ProviderInfo[],
  rules: FactoryTuning["builderLabelRules"],
): FactoryTuning["builderLabelRules"] {
  if (providers.length === 0) return rules;
  const offered = providers.map((p) => p.id);
  return rules.map((rule) => {
    if (!offered.includes(rule.provider)) {
      throw Object.assign(
        new Error(
          `Builder label rule “${rule.label}”: provider “${rule.provider}” is not offered by the runner (offered: ${offered.join(", ")})`,
        ),
        { code: "unknown_provider" },
      );
    }
    if (!rule.model) return rule;
    let resolved: { model: string } | undefined;
    try {
      resolved = resolveModelList(providers, [{ provider: rule.provider, model: rule.model }])[0];
    } catch (error) {
      throw Object.assign(new Error(`Builder label rule “${rule.label}”: ${errorMessage(error)}`), {
        code: "unknown_model",
      });
    }
    return resolved ? { ...rule, model: resolved.model } : rule;
  });
}

function toRouteOutcomes(rows: FactoryModelScoreRow[]): TaskRouteOutcome[] {
  return rows.flatMap((r) => {
    if (!r.agent) return [];
    return [
      {
        provider: r.agent.provider,
        model: r.agent.model,
        finished: r.finished,
        merged: r.accepted + r.sentBack,
        failed: r.failed,
        firstPass: r.accepted,
        reverted: 0,
      },
    ];
  });
}

function routeCandidates(ctx: FactoryContext, project: Project): TaskRouteCandidate[] {
  const out: TaskRouteCandidate[] = [];
  for (const provider of ctx.sessions.registered()) {
    const info = ctx.sessions.provider(provider);
    if (!info) continue;
    const models = ctx.sessions.models(provider);
    for (const m of models) {
      if (m.id === DEFAULT_MODEL_ID) continue;
      const unavailable = ctx.sessions.modelUnavailable(provider, m.id);
      const reason = (unavailable?.reason ?? "").toLowerCase();
      const benched = reason.includes("bench");
      out.push({
        provider,
        model: m.id,
        mayTrain: modelTrainingOf(info, m.id) === "may-train",
        benched,
        limited: Boolean(unavailable) && !benched,
        supportsReadOnly: info.capabilities.readOnly === true,
      });
    }
  }
  return out;
}

/** Resolve "Automatic (measured)" to a concrete provider/model, or null to use the role default. */
export function resolveMeasuredAgent(
  ctx: FactoryContext,
  project: Project,
  item: Pick<FactoryItem, "type">,
  role: "builder" | "reviewer",
): (AgentWanted & { routeReason: string }) | null {
  // Builders route by work type (docs/bug/feature) so rules can split them; reviewers route by "review".
  const task = role === "reviewer" ? "review" : taskKindForWorkType(item.type);
  const routing = ctx.settings.get().providers.taskRouting;
  const hasRules = routing.rules.some((r) => r.model && matchesTask(r.task, task));
  const items = ctx.store.items(project.id);
  const sessionIds = items.flatMap((i) =>
    [i.builderSessionId, i.reviewerSessionId].filter((id): id is string => id !== null),
  );
  const models = ctx.repo.modelsOf(sessionIds);
  const scores = modelScores(items, models, ctx.now(), 30);
  const outcomes = toRouteOutcomes(role === "reviewer" ? scores.reviewers : scores.builders);
  const hasMeasured = routing.source === "measured" && outcomes.some((o) => o.finished > 0);
  if (!hasRules && !hasMeasured) return null;

  const result = resolveTaskRoute({
    task,
    settings: { enabled: true, source: routing.source, rules: routing.rules },
    candidates: routeCandidates(ctx, project),
    outcomes,
    roleDefault: null,
    blocksTraining: projectBlocksTraining(project),
    requireReadOnly: role === "reviewer",
  });
  if (!result) return null;
  return {
    provider: result.provider,
    model: result.model,
    effort: null,
    own: true,
    routeReason: `Auto (measured): ${result.reason}`,
  };
}

/** The outcome of choosing who builds an item: the choice, the routing label actually used, and any fallback notice. */
export interface BuilderChoice {
  choice: AgentChoice | AgentWait;
  wanted: AgentWanted;
  /** The label whose rule routed this build, only when that provider and model actually run. */
  routedLabel: string | null;
  /** What to tell the user when a routed builder couldn't run and the build fell back. */
  notice: string | null;
  /** Why the task router picked this model (Automatic (measured)). */
  routeReason: string | null;
  /** The model fallback that ran instead of the asked one, when it couldn't. */
  fallback: ModelFallback | null;
  /** The asked model is gone and nothing else can run: the item fails with this. */
  failure: string | null;
}

function resolveWanted(
  ctx: FactoryContext,
  project: Project,
  item: Pick<FactoryItem, "type" | "id" | "projectId" | "issue"> & {
    investigation?: FactoryItem["investigation"];
    specApproval?: FactoryItem["specApproval"];
  },
  tuning: FactoryTuning,
  labels?: readonly string[],
): AgentWanted & { routeReason?: string } {
  const wanted = builderFor(ctx, project, item, tuning, labels ?? []);
  if (wanted.provider !== "measured") return wanted;
  const measured = resolveMeasuredAgent(ctx, project, item, "builder");
  if (!measured) return { ...wanted, provider: "auto", model: null, effort: null };
  const { routeReason, ...rest } = measured;
  return { ...wanted, ...rest, routeReason };
}

/**
 * Who builds an item, with label routing done honestly (#649): only labels a trusted actor
 * applied count (`label-trust.ts`); a matching rule routes the build, and when its provider or
 * model can't run the build falls back to the unrouted choice (the docs builder for docs items,
 * else the builder) with a notice naming the label — never silently recorded as routed.
 */
export async function chooseBuilderForItem(
  ctx: FactoryContext,
  project: Project,
  item: Pick<FactoryItem, "type" | "id" | "projectId" | "issue"> & {
    investigation?: FactoryItem["investigation"];
    specApproval?: FactoryItem["specApproval"];
  },
  tuning: FactoryTuning,
  what: string,
  trustedBuilder = false,
): Promise<BuilderChoice> {
  const labels = what === "spec" ? [] : await trustedIssueLabels(ctx, item);
  const wanted =
    what === "spec"
      ? (specAgentWanted(item, tuning) ?? builderFor(ctx, project, item, tuning))
      : resolveWanted(ctx, project, item, tuning, labels);
  const choice = chooseAgent(ctx, project, wanted, what, trustedBuilder);
  const routeReason = (wanted as AgentWanted & { routeReason?: string }).routeReason;
  let next: Omit<BuilderChoice, "fallback" | "failure">;
  if (!wanted.labelRule) {
    next = {
      choice,
      wanted,
      routedLabel: null,
      notice: null,
      routeReason: routeReason ?? null,
    };
  } else {
    const routed =
      !("waiting" in choice) &&
      choice.provider === wanted.provider &&
      (wanted.model === null || choice.model === wanted.model);
    if (routed) {
      next = { choice, wanted, routedLabel: wanted.labelRule, notice: null, routeReason: null };
    } else {
      const fallbackWanted = resolveWanted(ctx, project, item, tuning);
      const fallback = chooseAgent(ctx, project, fallbackWanted, what, trustedBuilder);
      if ("waiting" in fallback) {
        next = {
          choice: fallback,
          wanted: fallbackWanted,
          routedLabel: null,
          notice: null,
          routeReason: null,
        };
      } else {
        const name = (w: AgentWanted, c: AgentChoice) =>
          `${ctx.sessions.displayName(c.provider)} (${c.model ?? w.model ?? "its default model"})`;
        const asked = `${ctx.sessions.displayName(wanted.provider)} (${wanted.model ?? "its default model"})`;
        next = {
          choice: fallback,
          wanted: fallbackWanted,
          routedLabel: null,
          notice: `Label “${wanted.labelRule}” routes to ${asked}, which can't run now: building on ${name(fallbackWanted, fallback)} instead`,
          routeReason: null,
        };
      }
    }
  }
  // Last check before dispatch: a saved model the provider no longer offers must never start a
  // session that dies on "Model unavailable". The choice above is kept whenever it can run.
  const resolved = resolveAgentChoice(ctx, project, next.choice, what);
  return {
    ...next,
    choice: resolved.choice,
    fallback: resolved.fallback,
    failure: resolved.failure,
  };
}

/**
 * A factory's own choices, with the app's defaults (`settings.factory`) for the reviewer and the
 * scout it leaves on Automatic. A default whose provider isn't here any more (turned off, not
 * installed) counts as Automatic too. For builders see `builderFor`.
 */
export function withAgentDefaults(
  ctx: FactoryContext,
  projectId: string | undefined,
  tuning: FactoryTuning,
): FactoryTuning {
  const { reviewer, scout } = ctx.settings.get().factory;
  return {
    ...tuning,
    ...(tuning.reviewerProvider === "auto" &&
      isHere(ctx, projectId, reviewer.provider) && {
        reviewerProvider: reviewer.provider,
        reviewerModel: reviewer.model,
        reviewerEffort: reviewer.effort,
        reviewerSpeed: reviewer.speed,
        ...(tuning.reviewerModels.length === 0 && { reviewerModels: reviewer.models }),
      }),
    ...(tuning.scoutProvider === "auto" &&
      isHere(ctx, projectId, scout.provider) && {
        scoutProvider: scout.provider,
        scoutModel: scout.model,
        scoutSpeed: scout.speed,
      }),
  };
}

/** Whether a default names a provider the person has, able to work now or not. */
function isHere(ctx: FactoryContext, projectId: string | undefined, provider: string): boolean {
  if (provider === "auto") return false;
  return !ctx.sessions.unavailable(projectId).some((u) => u.provider === provider && isAbsent(u));
}

/**
 * Who builds an item, by the project's choices first. Docs nobody was chosen for, in the project
 * or for all its builders, go to the app's default for docs. `project`: null for one that doesn't
 * exist yet. A builder rule for one of the `labels` comes before all of that.
 */
export function builderFor(
  ctx: FactoryContext,
  project: Project | null,
  item: Pick<FactoryItem, "type"> & {
    id?: string;
    investigation?: FactoryItem["investigation"];
    specApproval?: FactoryItem["specApproval"];
  },
  tuning: FactoryTuning,
  labels: readonly string[] = [],
): AgentWanted {
  const wanted = builderWanted(item, tuning, labels);
  if (item.type !== "docs" || tuning.docsBuilderProvider || wanted.provider !== "auto")
    return wanted;
  const { docs } = ctx.settings.get().factory;
  if (!isHere(ctx, project?.id, docs.provider)) return wanted;
  return project && projectDefaultProvider(project)
    ? wanted
    : { ...docs, turn: item.id ? turnOf(item.id) : undefined, own: true };
}

/**
 * A feature's Analyze/spec-revision work on the configured spec agent when 'Specs by' is set.
 * Unset ('auto') keeps the builder agent. A feature past Analyze on the builder agent (an
 * approved or ungated spec) is implemented on the builder.
 */
export function specAgentWanted(
  item: Pick<FactoryItem, "type"> & {
    id?: string;
    investigation?: FactoryItem["investigation"];
    specApproval?: FactoryItem["specApproval"];
  },
  tuning: Pick<FactoryTuning, "specProvider" | "specModel" | "specEffort" | "specSpeed">,
): AgentWanted | null {
  if (item.type !== "feature" || !tuning.specProvider || tuning.specProvider === "auto") {
    return null;
  }
  const state = item.specApproval?.state;
  const onSpecStep = !item.investigation || state === "pending" || state === "changes_requested";
  if (!onSpecStep) return null;
  return {
    provider: tuning.specProvider,
    model: tuning.specModel,
    effort: tuning.specEffort,
    speed: tuning.specSpeed,
    turn: item.id ? turnOf(item.id) : undefined,
    own: true,
  };
}

/**
 * Who builds an item by its factory's settings: a matching builder label rule first (the issue's current labels, so a
 * maintainer's correction while queued counts), then docs on the docs builder when one is
 * chosen, the rest on the builder.
 */
export function builderWanted(
  item: Pick<FactoryItem, "type"> & {
    id?: string;
    investigation?: FactoryItem["investigation"];
    specApproval?: FactoryItem["specApproval"];
  },
  tuning: Pick<
    FactoryTuning,
    | "builderProvider"
    | "builderModel"
    | "builderModels"
    | "builderEffort"
    | "builderSpeed"
    | "docsBuilderProvider"
    | "docsBuilderModel"
    | "docsBuilderEffort"
    | "docsBuilderSpeed"
    | "builderLabelRules"
    | "specProvider"
    | "specModel"
    | "specSpeed"
    | "specEffort"
  >,
  labels: readonly string[] = [],
): AgentWanted {
  const rule = builderLabelRuleFor(labels, tuning.builderLabelRules ?? []);
  if (rule) {
    return {
      provider: rule.provider,
      model: rule.model,
      effort: rule.effort,
      speed: rule.speed,
      labelRule: rule.label,
    };
  }
  if (item.type === "docs" && tuning.docsBuilderProvider) {
    return {
      provider: tuning.docsBuilderProvider,
      model: tuning.docsBuilderModel,
      effort: tuning.docsBuilderEffort,
      speed: tuning.docsBuilderSpeed,
    };
  }
  const spec = specAgentWanted(item, tuning);
  if (spec) return spec;
  return {
    provider: tuning.builderProvider,
    model: tuning.builderModel,
    effort: tuning.builderEffort,
    speed: tuning.builderSpeed,
    models: tuning.builderModels,
    turn: item.id ? turnOf(item.id) : undefined,
  };
}

/** A stable number from a key, so new sessions spread across a model list in turn. */
export function turnOf(key: string): number {
  let n = 0;
  for (let i = 0; i < key.length; i++) n = (n * 31 + key.charCodeAt(i)) >>> 0;
  return n;
}

/** Where the scout and its area reviewers run: what the settings ask, and where new ones start. */
export interface ScoutAgent {
  wanted: AgentWanted;
  choice: AgentChoice | AgentWait;
}

/** The scout's and its area reviewers' provider and model (`scoutProvider`, `scoutModel`). */
export function scoutAgent(
  ctx: FactoryContext,
  project: Project,
  tuning: FactoryTuning,
): ScoutAgent {
  const { scoutProvider, scoutModel, scoutSpeed } = withAgentDefaults(ctx, project.id, tuning);
  const wanted = { provider: scoutProvider, model: scoutModel, speed: scoutSpeed, own: true };
  return { wanted, choice: chooseAgent(ctx, project, wanted, "scout") };
}

/** The factory setting that names this work's provider and model (the waiting notes point at it). */
function settingHint(what: string): string {
  const role = what === "scout" ? "Scout" : "Builder";
  return `Settings → Factory → Agents (${role} provider/model)`;
}

/**
 * Why no provider can take new work, naming the configured provider/model, the loaded ones and
 * the setting that fixes it: a configured provider the runner doesn't offer reads the same as one
 * backed off, and a bare "no provider available" sent people looking in the wrong place (#58).
 * `blocked` is why each loaded provider can't run; an empty registry is the runner still loading
 * (or away), which the next tick re-checks, so the wait is never permanent.
 */
function noProviderWaiting(
  ctx: FactoryContext,
  wanted: AgentWanted,
  what: string,
  blocked: readonly ({ provider: string } & Unavailable)[],
  registered: readonly string[],
): string {
  const hint = settingHint(what);
  const head = `Waiting: no ${what} provider available`;
  if (wanted.provider !== "auto" && !registered.includes(wanted.provider)) {
    const name = ctx.sessions.displayName(wanted.provider);
    const model = wanted.model ? ` with model "${wanted.model}"` : "";
    const loaded = registered.length
      ? ` Loaded providers: ${registered.map((id) => ctx.sessions.displayName(id)).join(", ")}.`
      : " The runner hasn't reported any providers yet.";
    return `${head}: ${name}${model} is not offered by the runner.${loaded} Re-checked every tick; if it stays missing, change it in ${hint}.`;
  }
  if (blocked.length) {
    const why = blocked
      .map((b) => unavailableText(ctx.sessions.displayName(b.provider), b))
      .join("; ");
    return `${head}: ${why}. Re-checked every tick; change it in ${hint} if that is wrong.`;
  }
  return `${head}: the runner hasn't reported any providers yet. Re-checked every tick; if none appears, install or sign in to one in Settings → Providers.`;
}

/**
 * The provider and model to start on: the wanted ones (with the wanted effort) when that provider
 * is available (offered by the runner, not backed off); otherwise another available provider
 * (the project's, then the agent default, then any), with its default model and effort. `auto`
 * is resolved to a checked provider and model too (a warm one first), never left to the provider:
 * its own default can be a model it no longer serves. Nothing available: it waits, naming the
 * configured provider/model, why each loaded one can't run and the setting to change (`what`
 * naming the work); the loop re-checks every tick, so a provider that loads or signs in is
 * picked up without anything external changing.
 */
export function chooseAgent(
  ctx: FactoryContext,
  project: Project,
  wanted: AgentWanted,
  what: string,
  trustedBuilder = false,
): AgentChoice | AgentWait {
  const providers = ctx.sessions.providers(project.id);
  const slots = providers.map((id) => ({
    id,
    ...ctx.sessions.placement(project, id, trustedBuilder),
  }));
  const available = slots.filter((s) => !s.reason).map((s) => s.id);
  if (providers.length && !available.length)
    return { waiting: `Waiting for ${what} capacity. ${slots[0]?.reason}` };
  const blocked = ctx.sessions.unavailable(project.id);
  const registered = ctx.sessions.registered();
  const chosen = wanted.provider !== "auto";
  // A configured model that is only the tail of a listed id (`Worker` for `9router/Worker`)
  // fails the provider's start every tick: say what it needs instead of starting on it (#58).
  if (chosen && wanted.model && available.includes(wanted.provider)) {
    const full = modelNeedingProvider(ctx.sessions.provider(wanted.provider), wanted.model);
    if (full)
      return {
        waiting: `Waiting: no ${what} provider available: model "${wanted.model}" needs its provider — use "${full}". Change it in ${settingHint(what)}.`,
      };
  }
  // The configured models, in order (the primary first): the first target that can run now.
  // Limits are tracked per model, so a limited model gives way to the next of its provider.
  // With a list, sessions take turns starting on a different entry (a stable number per item).
  const targets = [
    {
      provider: wanted.provider,
      model: wanted.model,
      effort: wanted.effort ?? null,
      speed: wanted.speed,
      listed: false,
    },
    ...(wanted.models ?? []).map((m) => ({
      provider: m.provider as string,
      model: m.model as string | null,
      effort: null as ReasoningEffort | null,
      speed: undefined as ModelSpeed | null | undefined,
      listed: true,
    })),
  ];
  const turn = targets.length > 1 ? (wanted.turn ?? 0) % targets.length : 0;
  const ordered = [...targets.slice(turn), ...targets.slice(0, turn)];
  for (const target of ordered) {
    if (target.provider === "auto" || !available.includes(target.provider)) continue;
    const model = pickModel(ctx, project, target.provider, target.model);
    if (model === "none") continue;
    return {
      provider: target.provider,
      model,
      speed: model === target.model ? target.speed : undefined,
      // A list entry runs at the highest level its model supports, whichever model it
      // lands on; the primary keeps what the settings asked (or the model's own default).
      effort: target.listed
        ? highestEffort(findModel(ctx.sessions.provider(target.provider), model))
        : model === target.model
          ? target.effort
          : highestEffort(findModel(ctx.sessions.provider(target.provider), model)),
      ...(wanted.own && target.provider === wanted.provider ? { own: true } : {}),
    };
  }
  const warm = slots.find((s) => s.warm && !s.reason);
  if (!chosen && warm) {
    const model = pickModel(ctx, project, warm.id, null);
    if (model !== "none" && modelAllowed(project, ctx.sessions.provider(warm.id), model))
      return { provider: warm.id, model, effort: null };
  }
  // A provider the runner doesn't offer must not read as available: starting on it fails every
  // tick and never reaches the fallback below, deadlocking the queue (#58). With nothing offered
  // yet, the wait below re-checks next tick instead. A provider is always named, even under
  // `auto`: leaving the model to the provider lets it pick its own default, which can be a
  // model it no longer serves ("Model unavailable" that never recovers).
  if (available.length === 0) {
    return { waiting: noProviderWaiting(ctx, wanted, what, blocked, registered) };
  }
  const roleDefault = ctx.settings.get().providers.agent.provider;
  const order = [wanted.provider, project.defaultProvider, roleDefault, ...available];
  for (const id of new Set(order.filter((p): p is string => Boolean(p)))) {
    if (!available.includes(id)) continue;
    const model = pickModel(ctx, project, id, id === wanted.provider ? wanted.model : null);
    if (model === "none") continue;
    return {
      provider: id,
      model,
      speed: id === wanted.provider && model === wanted.model ? wanted.speed : undefined,
      effort: id === wanted.provider && model === wanted.model ? (wanted.effort ?? null) : null,
    };
  }
  const configured =
    chosen && wanted.model
      ? ` (including the configured model "${wanted.model}" on ${ctx.sessions.displayName(wanted.provider)})`
      : "";
  // Say what actually blocks: a provider whose models are all paid/unknown is not "at its limit".
  const freeProvider = available.find((id) => {
    const models = ctx.sessions.models(id);
    if (models.length === 0) return true;
    return models.some(
      (m) =>
        !ctx.sessions.modelUnavailable(id, m.id) &&
        mayAutoPick(m, id) &&
        modelAllowed(project, ctx.sessions.provider(id), m.id),
    );
  });
  return {
    waiting: freeProvider
      ? `Waiting: every model of ${what} providers is at its limit${configured} — re-checked every tick; change it in ${settingHint(what)} if that is wrong.`
      : `Waiting: no FREE model is available for ${what}${configured}: agents may only use free models from OpenCode, OpenCode Go and the providers set up in Pi. Re-checked every tick; connect OpenCode or change it in ${settingHint(what)}.`,
  };
}

/** One model checked against the provider's registry before a factory session starts. */
interface DispatchModel {
  /** The listed model to start on; the provider's default is resolved to its entry. */
  model: string | null;
  /** The concrete model the ask meant (null: the provider's default isn't known). */
  intended: string | null;
  /** Why it can't run; null when it can. */
  reason: string | null;
  /** The ask names a model the provider doesn't offer: a config problem, not a limit. */
  gone: boolean;
}

/**
 * `provider`/`model` as a start can use it. A null model (or `default`) is resolved to a listed
 * model, so the provider never picks its own default - the one that can be a model it no longer
 * serves. A model the provider lists is kept as asked; one it doesn't is gone, unless the user
 * added it as a custom model or the provider hasn't listed anything yet (nothing to judge).
 */
function dispatchModel(
  ctx: FactoryContext,
  project: Project,
  provider: string,
  asked: string | null,
): DispatchModel {
  const model = asked === DEFAULT_MODEL_ID ? null : asked;
  const info = ctx.sessions.provider(provider);
  const models = ctx.sessions.models(provider);
  const name = ctx.sessions.displayName(provider);
  const why = (id: string | null) => ctx.sessions.modelUnavailable(provider, id);
  const policy = (id: string | null) =>
    modelAllowed(project, info, id)
      ? null
      : `${name}: may train on what it is sent, and the project blocks that`;
  const say = (id: string | null) => {
    const u = why(id);
    return u ? `${name}: ${u.reason}` : policy(id);
  };
  if (models.length === 0) {
    return { model, intended: model, reason: say(model), gone: false };
  }
  if (model === null) {
    const fallback = findModel(info, null);
    // The "default" entry is the provider's own choice, not a model to pin.
    const intended = fallback && fallback.id !== DEFAULT_MODEL_ID ? fallback.id : null;
    const first = [...(intended ? [intended] : []), ...models.map((m) => m.id)]
      .filter((id) => id !== DEFAULT_MODEL_ID)
      .find((id) => !why(id) && modelAllowed(project, info, id));
    if (first && (intended === null || first === intended))
      return { model: first, intended, reason: null, gone: false };
    if (first)
      return {
        model: first,
        intended,
        reason: `${name}: its default model "${intended}" is unavailable`,
        gone: false,
      };
    return {
      model: intended,
      intended,
      reason: say(intended) ?? `${name}: every model is unavailable`,
      gone: false,
    };
  }
  if (
    findModel(info, model) ||
    (ctx.settings.get().models.custom[provider] ?? []).some((m) => m.id === model)
  ) {
    return { model, intended: model, reason: say(model), gone: false };
  }
  return {
    model,
    intended: model,
    reason: `${name} doesn't list the model "${model}" any more`,
    gone: true,
  };
}

/** A start that had to run on another model than the one asked for. */
export interface ModelFallback {
  /** The model asked for, as people read it: `OpenCode (opencode-go/muse-ember-1.1-free)`. */
  asked: string;
  /** Where the work runs instead. */
  used: string;
  /** Why the asked one can't run. */
  reason: string;
}

/** A choice checked against the registry, with what happened when it couldn't run. */
export interface ResolvedAgentChoice {
  choice: AgentChoice | AgentWait;
  fallback: ModelFallback | null;
  /**
   * The asked model is gone (not a limit) and no fallback can run: the work fails with this
   * instead of starting a session that dies on "Model unavailable" every tick.
   */
  failure: string | null;
}

/**
 * The choice to dispatch, checked against the provider's model registry: the asked one as is
 * when it can run (never silently swapped), else the project's default provider/model, else the
 * first ready provider's default, with a warning for the item. When nothing can run it waits -
 * or, for a model the provider doesn't offer at all, fails with a reason that names the setting.
 */
export function resolveAgentChoice(
  ctx: FactoryContext,
  project: Project,
  asked: AgentChoice | AgentWait,
  what: string,
): ResolvedAgentChoice {
  if ("waiting" in asked) return { choice: asked, fallback: null, failure: null };
  const first = dispatchModel(ctx, project, asked.provider, asked.model);
  if (!first.reason) {
    if (first.model === asked.model) return { choice: asked, fallback: null, failure: null };
    // The provider's default, named: the same model it would pick, pinned so it can't drift.
    return { choice: { ...asked, model: first.model }, fallback: null, failure: null };
  }
  const name = (provider: string, model: string | null) =>
    model ? `${ctx.sessions.displayName(provider)} (${model})` : ctx.sessions.displayName(provider);
  const ready = ctx.sessions.providers(project.id);
  const targets: Array<{ provider: string; model: string | null }> = [];
  if (project.defaultProvider) {
    targets.push({ provider: project.defaultProvider, model: project.defaultModel ?? null });
  }
  for (const id of ready) targets.push({ provider: id, model: null });
  for (const target of targets) {
    if (!ready.includes(target.provider)) continue;
    const next = dispatchModel(ctx, project, target.provider, target.model);
    if (next.reason) continue;
    const used = name(target.provider, next.model);
    return {
      choice: { provider: target.provider, model: next.model, effort: null },
      fallback: {
        asked: name(asked.provider, first.intended ?? asked.model),
        used,
        reason: first.reason,
      },
      failure: null,
    };
  }
  const hint = settingHint(what);
  if (first.gone) {
    const failure = `No model available for ${what}: ${first.reason}, and no other model can run now. Change it in ${hint}.`;
    return { choice: { waiting: failure }, fallback: null, failure };
  }
  return {
    choice: {
      waiting: `Waiting: ${first.reason}. Re-checked every tick; change it in ${hint} if that is wrong.`,
    },
    fallback: null,
    failure: null,
  };
}

/**
 * The first model of `provider` that can take work now: the preferred one, then the provider's
 * default, then the rest, and only a FREE one (the owner's free-models-only directive, applied
 * from the live catalog). `none` when it lists models and every one is backed off, may train in
 * a project that blocks it (#10), or is paid/unknown; with no list yet nothing can be judged, so
 * it waits (`none`) rather than starting on an unknown model.
 */
function pickModel(
  ctx: FactoryContext,
  project: Project,
  provider: string,
  preferred: string | null,
): string | null | "none" {
  const info = ctx.sessions.provider(provider);
  const models = ctx.sessions.models(provider);
  // A preferred model the provider no longer lists (free models come and go) is skipped,
  // like any removed model; one it lists under an alias still resolves through `findModel`.
  // Absence from the global list proves nothing for a custom id the user added, or for a
  // provider whose models are per-project (its project list is read in the worktree).
  const custom = preferred
    ? (ctx.settings.get().models.custom[provider] ?? []).some((m) => m.id === preferred)
    : false;
  const listed =
    !preferred ||
    models.length === 0 ||
    findModel({ models }, preferred) ||
    custom ||
    info?.capabilities.projectModels === true;
  const order = [
    ...(preferred && listed ? [preferred] : []),
    ...models.filter((m) => m.isDefault).map((m) => m.id),
    ...models.map((m) => m.id),
  ];
  for (const id of new Set(order)) {
    if (!modelAllowed(project, info, id)) continue;
    if (ctx.sessions.modelUnavailable(provider, id)) continue;
    const entry = findModel({ models }, id);
    // Unknown free status blocks: only a model the catalog explicitly reports free may run.
    if (freeModelBlockReason(entry ?? { id }, provider) !== null) continue;
    if (id !== preferred && isNamedOnlyModel({ id }, provider)) continue;
    return id;
  }
  // Nothing listed yet (the provider still loading): free status can't be judged here; the
  // launcher checks the live catalog again before a session reaches the provider.
  if (models.length === 0) {
    if (ctx.sessions.modelUnavailable(provider, null)) return "none";
    return preferred ?? null;
  }
  return "none";
}

/**
 * The effort a session starts with: the one asked for when its provider has reasoning effort
 * and the model (as the model picker resolves it: by id, by the full id an alias runs, else the
 * provider's default model) lists that level; otherwise null, the model's own default. A
 * provider the runner hasn't reported yet, or one that lists no models, lets it through: the
 * provider decides, as for a person's own start.
 */
export function supportedEffort(
  provider: Pick<ProviderInfo, "capabilities" | "models"> | undefined,
  model: string | null,
  effort: ReasoningEffort | null | undefined,
): ReasoningEffort | null {
  if (!effort || !provider) return effort ?? null;
  if (!provider.capabilities.reasoningEffort) return null;
  const { models } = provider;
  const entry =
    models.find((m) => m.id === (model ?? DEFAULT_MODEL_ID)) ??
    (model ? models.find((m) => m.resolvedId === model) : undefined) ??
    models.find((m) => m.isDefault) ??
    models[0];
  if (!entry) return effort;
  return entry.efforts.includes(effort) ? effort : null;
}

/**
 * Whether a long-lived scout or area reviewer session should be replaced by a fresh one before
 * its next round: the settings name a provider (not `auto`, which reuses any session as it always
 * has) and the session doesn't run where a new one would start, on another provider or, when a
 * model is set, another model (`modelMatches`, given the models its provider lists). A model left
 * to the provider's default matches any (sessions keep the default they resolved to). Compared
 * with the choice rather than the settings, so while the chosen provider is unavailable a session
 * on the fallback is kept instead of replaced each round.
 */
export function needsFreshSession(
  session: Pick<Session, "provider" | "model" | "speed">,
  { wanted, choice }: ScoutAgent,
  models: readonly ModelInfo[],
): boolean {
  if (wanted.provider === "auto" || "waiting" in choice || choice.provider === "auto") return false;
  if (session.provider !== choice.provider) return true;
  const model = choice.model
    ? models.find((m) => m.id === choice.model || m.resolvedId === choice.model)
    : (models.find((m) => m.isDefault) ?? models[0]);
  const speed = model?.speeds?.some((s) => s.id === choice.speed) ? choice.speed : null;
  if ((session.speed ?? null) !== speed) return true;
  return choice.model !== null && !modelMatches(models, choice.model, session.model);
}

/** The model id that stands for "the provider's default model", like no model at all. */
export const DEFAULT_MODEL_ID = "default";

/** Lowercase words of an id or a name: `claude-opus-5-5` and `Opus 5.5` → `claude opus 5 5`. */
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s_\-.]+/g, " ")
    .trim();

/**
 * Whether a session runs the model `chosen` names. A session's stored model doesn't stay the id
 * it started with: a provider that lists aliases (Claude Code's `haiku`) reports the full id once
 * the session starts (`claude-haiku-5-5`), and the session takes it. So it matches the chosen id
 * itself; the full id that alias runs today (`ModelInfo.resolvedId`); else, as the model picker
 * does, a versioned label the full id ends with ("Haiku 4.5" for `claude-haiku-4-5`); else, for
 * an alias without a version (before the provider's model list is known), a full id that names
 * it as one of its words. `default`, like no model, is the provider's default, which any matches.
 */
export function modelMatches(
  models: readonly ModelInfo[],
  chosen: string,
  actual: string | null,
): boolean {
  if (chosen === DEFAULT_MODEL_ID || actual === chosen) return true;
  if (!actual) return false;
  const entry = models.find((m) => m.id === chosen);
  if (entry?.resolvedId) return entry.resolvedId === actual;
  const id = words(actual);
  const label = words(entry?.label ?? "");
  if (/\d/.test(label) && (id === label || id.endsWith(` ${label}`))) return true;
  return !/\d/.test(chosen) && id.split(" ").includes(words(chosen));
}
