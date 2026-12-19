import type {
  FactoryItem,
  FactoryTuning,
  ModelInfo,
  ModelRef,
  ModelSpeed,
  Project,
  ProviderInfo,
  ReasoningEffort,
  Session,
} from "@codeden/contracts";
import { freeModelBlockReason } from "@codeden/contracts";
import { errorMessage } from "../errors";
import {
  findModel,
  highestEffort,
  modelNeedingProvider,
  resolveModelList,
} from "../providers/model-choice";
import { modelAllowed } from "../providers/model-data-policy";
import { type Unavailable, unavailableText } from "./availability";
import type { FactoryContext } from "./context";
import { trustedIssueLabels } from "./label-trust";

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

/** The outcome of choosing who builds an item: the choice, the routing label actually used, and any fallback notice. */
export interface BuilderChoice {
  choice: AgentChoice | AgentWait;
  wanted: AgentWanted;
  /** The label whose rule routed this build, only when that provider and model actually run. */
  routedLabel: string | null;
  /** What to tell the user when a routed builder couldn't run and the build fell back. */
  notice: string | null;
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
  item: Pick<FactoryItem, "type" | "id" | "projectId" | "issue">,
  tuning: FactoryTuning,
  what: string,
  trustedBuilder = false,
): Promise<BuilderChoice> {
  const labels = await trustedIssueLabels(ctx, item);
  const wanted = builderWanted(item, tuning, labels);
  const choice = chooseAgent(ctx, project, wanted, what, trustedBuilder);
  if (!wanted.labelRule) return { choice, wanted, routedLabel: null, notice: null };
  const routed =
    !("waiting" in choice) &&
    choice.provider === wanted.provider &&
    (wanted.model === null || choice.model === wanted.model);
  if (routed) return { choice, wanted, routedLabel: wanted.labelRule, notice: null };
  const fallbackWanted = builderWanted(item, tuning, []);
  const fallback = chooseAgent(ctx, project, fallbackWanted, what, trustedBuilder);
  if ("waiting" in fallback)
    return { choice: fallback, wanted: fallbackWanted, routedLabel: null, notice: null };
  const name = (w: AgentWanted, c: AgentChoice) =>
    `${ctx.sessions.displayName(c.provider)} (${c.model ?? w.model ?? "its default model"})`;
  const asked = `${ctx.sessions.displayName(wanted.provider)} (${wanted.model ?? "its default model"})`;
  return {
    choice: fallback,
    wanted: fallbackWanted,
    routedLabel: null,
    notice: `Label “${wanted.labelRule}” routes to ${asked}, which can't run now: building on ${name(fallbackWanted, fallback)} instead`,
  };
}

/**
 * Who builds an item: a matching builder label rule first (the issue's current labels, so a
 * maintainer's correction while queued counts), then docs on the docs builder when one is
 * chosen, the rest on the builder.
 */
export function builderWanted(
  item: Pick<FactoryItem, "type"> & { id?: string },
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
  tuning: Pick<FactoryTuning, "scoutProvider" | "scoutModel" | "scoutSpeed">,
): ScoutAgent {
  const wanted = {
    provider: tuning.scoutProvider,
    model: tuning.scoutModel,
    speed: tuning.scoutSpeed,
  };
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
 * stays `auto` while every provider is available. Nothing available: it waits, naming the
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
    };
  }
  const warm = slots.find((s) => s.warm && !s.reason);
  if (!chosen && warm) {
    const model = pickModel(ctx, project, warm.id, null);
    if (model !== "none") return { provider: warm.id, model, effort: null };
  }
  // A provider the runner doesn't offer must not read as available: starting on it fails every
  // tick and never reaches the fallback below, deadlocking the queue (#58). With nothing offered
  // yet, the wait below re-checks next tick instead. A provider is always named with a concrete
  // free model, even under `auto`: leaving it to the provider lets it pick its own default,
  // which can be a paid model or one it no longer serves.
  const offered = chosen ? registered.includes(wanted.provider) : registered.length > 0;
  if (
    offered &&
    blocked.length === 0 &&
    providers.length === available.length &&
    (!chosen || modelAllowed(project, ctx.sessions.provider(wanted.provider), wanted.model))
  ) {
    const model = pickModel(ctx, project, wanted.provider, chosen ? wanted.model : null);
    if (model !== "none") {
      return {
        provider: wanted.provider,
        model,
        speed: chosen && model === wanted.model ? wanted.speed : undefined,
        effort:
          chosen && model === wanted.model
            ? (wanted.effort ?? null)
            : highestEffort(findModel(ctx.sessions.provider(wanted.provider), model)),
      };
    }
  }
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
  return {
    waiting: `Waiting: every model of ${what} providers is at its limit${configured} — re-checked every tick; change it in ${settingHint(what)} if that is wrong.`,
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
const DEFAULT_MODEL_ID = "default";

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
