import type { FactoryTuning, ModelSpeed, ReasoningEffort } from "@codeden/contracts";
import { type Unavailable, unavailableText } from "./availability";

/** Where the reviewer's provider and model are set (the waiting notes point at it). */
const REVIEWER_SETTING = "Settings → Factory → Agents (Reviewer provider/model)";

/**
 * Which provider and model run a review (§10.1, Review). Pure: the caller passes the providers
 * available now and why the others aren't.
 */

/** Providers tried for reviews, in order, when the author's provider is excluded. */
const REVIEW_ORDER = ["codex", "claude"];

export interface ReviewerChoice {
  wait: false;
  provider: string;
  /** Null: the provider's default model. */
  model: string | null;
  /**
   * The reasoning effort the settings ask for (`reviewerEffort`) on the chosen provider; null:
   * the model's default, and always under `auto` or on a fallback.
   */
  effort: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /** True when the reviewer runs on a different provider from the author. */
  crossProvider: boolean;
  /** Why the review doesn't run where the settings ask (fallback, same provider). */
  note: string | null;
}

/** No provider the settings allow is available: the review waits, with the item note. */
export interface ReviewerWait {
  wait: true;
  note: string;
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
 * The configured reviewer when it is available. With `auto`, a provider other than the
 * author's (Codex reviews Claude's work and vice versa), and the author's own only when no
 * other provider is installed at all. When the wanted provider is unavailable, the
 * `reviewerFallback` decides: the builder's provider and model, any available provider, or
 * waiting. With nothing available at all, the review waits.
 */
export function pickReviewer(input: ReviewerInput): ReviewerChoice | ReviewerWait {
  const { author, tuning, available } = input;
  const name = input.name ?? ((id: string) => id);
  if (available.length === 0) {
    // Name why each loaded provider can't run (and where to change the reviewer), not just that
    // none can: a configured provider the runner doesn't offer left no trace in this note (#58).
    const why = input.unavailable.map((u) => unavailableText(name(u.provider), u)).join("; ");
    const detail = why ? `: ${why}` : ": the runner hasn't reported any providers yet";
    return {
      wait: true,
      note: `Waiting: no review provider available${detail}. Re-checked every tick; change it in ${REVIEWER_SETTING} if that is wrong.`,
    };
  }
  let wanted: string;
  if (tuning.reviewerProvider !== "auto") {
    wanted = tuning.reviewerProvider;
    if (available.includes(wanted)) {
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
          effort: target.listed
            ? (input.effortOf?.(target.provider, model) ?? null)
            : model === target.model
              ? tuning.reviewerEffort
              : (input.effortOf?.(target.provider, model) ?? null),
          speed: model === target.model ? tuning.reviewerSpeed : undefined,
          crossProvider: target.provider !== author.provider,
          note: null,
        };
      }
    }
  } else {
    const others = available.filter((p) => p !== author.provider);
    const preferred = [...REVIEW_ORDER, ...others].find((p) => others.includes(p));
    if (preferred) {
      return {
        wait: false,
        provider: preferred,
        model: usableModel(input, preferred, null) ?? null,
        effort: null,
        crossProvider: true,
        note: null,
      };
    }
    const blocked = input.unavailable.find((u) => u.provider !== author.provider);
    if (!blocked) {
      // Only one provider at all: the review runs on the author's, as it always has.
      const same =
        author.provider && available.includes(author.provider) ? author.provider : available[0];
      return {
        wait: false,
        provider: same as string,
        model:
          usableModel(
            input,
            same as string,
            null,
            same === author.provider ? author.model : null,
          ) ?? null,
        effort: null,
        crossProvider: false,
        note: `No provider other than ${name(same as string)} is available; the review ran on the same provider as the author.`,
      };
    }
    wanted = blocked.provider;
  }
  // A chosen provider absent from `unavailable` too is one the runner doesn't offer at all;
  // one that is offered but reached here has no usable model left.
  const why = input.unavailable.find((u) => u.provider === wanted) ?? {
    reason: available.includes(wanted)
      ? "at its usage limit on every model"
      : "not offered by the runner",
    until: null,
  };
  return fallback(input, unavailableText(name(wanted), why), name);
}

function fallback(
  input: ReviewerInput,
  reason: string,
  name: (id: string) => string,
): ReviewerChoice | ReviewerWait {
  const { author, available } = input;
  const mode = input.tuning.reviewerFallback;
  if (mode === "wait")
    return {
      wait: true,
      note: `Waiting: ${reason}. Re-checked every tick; change it in ${REVIEWER_SETTING} if that is wrong.`,
    };
  if (mode === "builder" && author.provider && available.includes(author.provider)) {
    return {
      wait: false,
      provider: author.provider,
      model: usableModel(input, author.provider, author.model) ?? author.model,
      effort: null,
      crossProvider: false,
      note: `${reason}; the review ran on the builder's provider (${name(author.provider)}) in a fresh session.`,
    };
  }
  // `any`, or the builder's provider is unavailable too.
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
    crossProvider: other !== author.provider,
    note: `${reason}; the review ran on ${name(other)}.`,
  };
}
