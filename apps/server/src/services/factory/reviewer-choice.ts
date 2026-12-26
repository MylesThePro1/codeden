import type { FactoryTuning, ModelSpeed, ReasoningEffort } from "@codeden/contracts";
import { isAbsent, NO_USABLE_MODEL, type Unavailable, unavailableText } from "./availability";

/** Where the reviewer's provider and model are set (the waiting notes point at it). */
const REVIEWER_SETTING = "Settings → Factory → Agents (Reviewer provider/model)";
const RECHECKED = `Re-checked every tick; change it in ${REVIEWER_SETTING} if that is wrong.`;

/**
 * Which provider and model run a review (§10.1, Review). Pure: the caller passes the providers
 * available now and why the others aren't.
 */

/** Providers tried first where any available one may review. */
const REVIEW_ORDER = ["codex", "claude"];

export interface ReviewerChoice {
  wait: false;
  provider: string;
  /** Null: the provider's default model. */
  model: string | null;
  /**
   * The reasoning effort the settings ask for (`reviewerEffort`) on the chosen provider; null:
   * the default, and always under `auto` or on a fallback.
   */
  effort: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /** Chosen for reviews: what it leaves open is the provider's default (`AgentWanted.own`). */
  own?: boolean;
  /** Why the review doesn't run where the settings ask (a fallback). */
  note: string | null;
}

/** No provider the settings allow is available: the review waits, with the item note. */
export interface ReviewerWait {
  wait: true;
  note: string;
  /** The provider it waits for; null: any, while none can take work. */
  provider: string | null;
}

export interface ReviewerInput {
  /** The builder's provider and model (null when not known). */
  author: { provider: string | null; model: string | null };
  tuning: Pick<
    FactoryTuning,
    | "reviewerProvider"
    | "reviewerModel"
    | "reviewerModels"
    | "reviewerEffort"
    | "reviewerSpeed"
    | "reviewerFallback"
  >;
  /** Providers that can take new work now. */
  available: readonly string[];
  /** Providers the runner offers that can't, and why. */
  unavailable: ReadonlyArray<{ provider: string } & Unavailable>;
  /**
   * The models of a provider that can take work now (null: its default). Absent: every model
   * the provider lists. Lets a model at its own limit give way to another of the same provider.
   */
  usableModels?: (provider: string) => readonly (string | null)[];
  /** The highest effort a model supports, for a fallback entry that names none. */
  effortOf?: (provider: string, model: string | null) => ReasoningEffort | null;
  /** Which configured model a new session starts on: they take turns by this number. */
  turn?: number;
  /** A provider's name for notes. */
  name?: (id: string) => string;
}

/** The model to run on `provider`: the wanted one when usable (and not `avoid`), else the first usable. */
function usableModel(
  input: ReviewerInput,
  provider: string,
  wanted: string | null,
  avoid?: string | null,
): string | null | undefined {
  const usable = input.usableModels?.(provider);
  if (!usable) return wanted;
  if (wanted && usable.includes(wanted) && wanted !== avoid) return wanted;
  return usable.find((m) => m !== avoid) ?? usable[0];
}

/**
 * The configured reviewer when it is available. `auto` is the agent that built the change, in a
 * session of its own: most people have one provider, and one is enough. When the wanted provider
 * is unavailable, the `reviewerFallback` decides: the builder's provider and model, any available
 * provider, or waiting. It never moves on to whatever else happens to be installed by itself:
 * with the builder's out of action too, the review waits for either. With nothing available at
 * all, it waits as well.
 */
export function pickReviewer(input: ReviewerInput): ReviewerChoice | ReviewerWait {
  const { author, tuning, available } = input;
  if (available.length === 0) {
    // Name why each loaded provider can't run (and where to change the reviewer), not just that
    // none can: a configured provider the runner doesn't offer left no trace in this note (#58).
    const name = input.name ?? ((id: string) => id);
    const why = input.unavailable.map((u) => unavailableText(name(u.provider), u)).join("; ");
    const detail = why ? `: ${why}` : ": the runner hasn't reported any providers yet";
    return {
      wait: true,
      note: `Waiting: no review provider available${detail}. ${RECHECKED}`,
      provider: null,
    };
  }
  if (tuning.reviewerProvider !== "auto") {
    const wanted = tuning.reviewerProvider;
    if (!available.includes(wanted)) return fallback(input, wanted);
    // The chosen model, then the list; with a list, reviews take turns starting on an entry.
    const targets = [
      { provider: wanted, model: tuning.reviewerModel, listed: false },
      ...tuning.reviewerModels.map((m) => ({
        provider: m.provider as string,
        model: m.model,
        listed: true,
      })),
    ];
    const turn = targets.length > 1 ? (input.turn ?? 0) % targets.length : 0;
    for (const target of [...targets.slice(turn), ...targets.slice(0, turn)]) {
      if (!available.includes(target.provider)) continue;
      const model = usableModel(
        input,
        target.provider,
        target.model,
        target.provider === author.provider ? author.model : null,
      );
      if (model === undefined) continue;
      return {
        wait: false,
        provider: target.provider,
        model,
        // A list entry runs at the highest level its model supports; the primary keeps
        // the effort the settings asked for on its own model.
        effort:
          !target.listed && model === target.model
            ? tuning.reviewerEffort
            : (input.effortOf?.(target.provider, model) ?? null),
        speed: model === target.model ? tuning.reviewerSpeed : undefined,
        ...(target.provider === wanted ? { own: true } : {}),
        note: null,
      };
    }
    return fallback(input, wanted);
  }
  // Nobody knows who built it: whoever is there reviews.
  const { provider = null, model } = author.provider
    ? author
    : { provider: available[0] ?? null, model: null };
  if (!provider || !available.includes(provider)) return fallback(input, provider ?? "");
  const runs = usableModel(input, provider, model);
  if (runs === undefined) return fallback(input, provider);
  return { wait: false, provider, model: runs, effort: null, note: null };
}

/** `wanted` can't review now: what the settings say to do instead. */
function fallback(input: ReviewerInput, wanted: string): ReviewerChoice | ReviewerWait {
  const { author, available, unavailable } = input;
  const name = input.name ?? ((id: string) => id);
  const why = (id: string) => unavailable.find((u) => u.provider === id);
  // A chosen provider absent from `unavailable` too is one the runner doesn't offer at all;
  // one that is offered but reached here has no usable model left.
  const reason = unavailableText(
    name(wanted),
    why(wanted) ??
      (available.includes(wanted)
        ? NO_USABLE_MODEL
        : { reason: "not offered by the runner", until: null }),
  );
  const mode = input.tuning.reviewerFallback;
  if (mode === "wait")
    return { wait: true, note: `Waiting: ${reason}. ${RECHECKED}`, provider: wanted };
  if (mode === "builder" && author.provider) {
    const model = usableModel(input, author.provider, author.model);
    if (available.includes(author.provider) && model !== undefined) {
      return {
        wait: false,
        provider: author.provider,
        model,
        effort: null,
        note: `${reason}; the review ran on the builder's provider (${name(author.provider)}) in a fresh session.`,
      };
    }
    const own = why(author.provider);
    // With only its models used up, another provider reviews: the free models anywhere may.
    if (own && !isAbsent(own) && own.reason !== NO_USABLE_MODEL.reason) {
      const both =
        wanted === author.provider ? "" : `, and ${unavailableText(name(author.provider), own)}`;
      return { wait: true, note: `Waiting: ${reason}${both}`, provider: author.provider };
    }
  }
  // `any`, or the builder's provider isn't there any more.
  const other =
    [...REVIEW_ORDER, ...available].find((p) => available.includes(p) && p !== author.provider) ??
    (available[0] as string);
  return {
    wait: false,
    provider: other,
    model:
      usableModel(input, other, other === author.provider ? author.model : null) ??
      (other === author.provider ? author.model : null),
    effort: null,
    note: `${reason}; the review ran on ${name(other)}.`,
  };
}
