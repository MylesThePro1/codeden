import type { ModelPrice } from "@codeden/contracts";

/**
 * What models served for free would cost through an API: list prices in USD per million tokens
 * for the "API-equivalent" figures in reports. Never a bill, so they are kept apart from
 * `BUNDLED_PRICES`: a cost from here is `notionalUsd` and never counts towards a limit.
 *
 * Averages of the listings on models.dev and OpenRouter, checked on `AS_OF`. Where a maker's
 * own documented price has moved on and the listings lag it, the documented price stands
 * (glm-5.3-flash: Z.ai has charged $0.15/$0.50 since 2026-09-10).
 */

const AS_OF = "2026-12-30";
const SOURCE = "https://models.dev";

type Row = [model: string, label: string, input: number, output: number, read: number];

const ROWS: Row[] = [
  ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 0.1375, 0.5675, 0.0026],
  ["subq-savant", "SubQ Savant", 0.0625, 0.3125, 0.00625],
  ["muse-ember-1.1", "Muse Ember 1.1", 0.07, 0.35, 0.002],
  ["muse-ember", "Muse Ember", 0.1, 0.5, 0.004],
  ["beam", "Reflection Beam", 0.125, 0.4, 0.015],
  ["nemotron-3.5-lightning", "Nemotron 3.5 Lightning", 0.0483, 0.14, 0.0217],
  ["nemotron-3.5-super", "Nemotron 3.5 Super", 0.1667, 0.49, 0.0267],
  ["nemotron-3-super", "Nemotron 3 Super", 0.125, 0.5667, 0.125],
  ["gemini-helium", "Gemini Helium", 1.5, 7.5, 0.075],
  ["gemini-4-hydrogen", "Gemini 4 Hydrogen", 1.5, 7.5, 0.075],
  ["gemini-3.8-flash", "Gemini 3.8 Flash", 0.825, 4.125, 0.0825],
  ["gemini-3.6-flash", "Gemini 3.6 Flash", 0.75, 3.75, 0.075],
  ["mistral-5-nano", "Mistral 5 Nano", 0.105, 0.3, 0.0125],
  ["kimi-k3.1-pro", "Kimi K3.1 Pro", 2, 10, 0.2],
  ["hy4-flash", "Hy4 Flash", 0.07, 0.281, 0.003],
  ["hy4", "Hy4", 0.834, 2.501, 0.042],
  ["mimo-v2.6-flash", "MiMo V2.6 Flash", 0.14, 0.28, 0.0028],
  ["mimo-2.6-flash", "MiMo V2.6 Flash", 0.14, 0.28, 0.0028],
  ["glm-5.4", "GLM-5.4", 1.4, 4.4, 0.26],
  ["glm-5.3-flash", "GLM-5.3 Flash", 0.15, 0.5, 0.03],
  ["minimax-m3.1-flash", "MiniMax M3.1 Flash", 0.15, 0.6, 0.015],
  ["gpt-6-luna", "GPT-6 Luna", 0.1, 0.5, 0.01],
  ["claude-haiku-5-5", "Haiku 5.5", 0.1, 0.5, 0.01],
];

const FREE_LIST = ROWS.map(
  ([model, label, input, output, read]): ModelPrice => ({
    provider: "free",
    model,
    label,
    inputPerMTok: input,
    outputPerMTok: output,
    cacheReadPerMTok: read,
    cacheWritePerMTok: 0,
    asOf: AS_OF,
    sourceUrl: SOURCE,
  }),
);

/** Longest first, so `muse-ember-1.1` wins over `muse-ember`. */
const BY_LENGTH = [...FREE_LIST].sort((a, b) => b.model.length - a.model.length);

const mean = (field: "inputPerMTok" | "outputPerMTok" | "cacheReadPerMTok") => {
  // The models agents run most of the time; the few dear ones would double the average.
  const usual = FREE_LIST.filter((p) => p.inputPerMTok <= 0.2);
  const sum = usual.reduce((total, p) => total + p[field], 0);
  return Math.round((sum / usual.length) * 1e4) / 1e4;
};

/** For free models whose maker or price isn't public (Iceman, Big Pickle). */
const TYPICAL: ModelPrice = {
  provider: "free",
  model: "free-model-average",
  inputPerMTok: mean("inputPerMTok"),
  outputPerMTok: mean("outputPerMTok"),
  cacheReadPerMTok: mean("cacheReadPerMTok"),
  cacheWritePerMTok: 0,
  asOf: AS_OF,
};

/** Every free-model list price, for the price table; the average comes last. */
export const FREE_PRICES: ModelPrice[] = [...FREE_LIST, TYPICAL];

/** Providers whose every model is free to use. */
const FREE_PROVIDERS = new Set(["freecode", "freepi", "deepai", "freebuff"]);
/** Providers with a price table of their own: they bill what they serve. */
const PRICED_PROVIDERS = new Set(["claude", "codex"]);
const FREE_ID =
  /(?::free|-free|-contributor)$|(?:^|\/)(?:big-pickle|tidepool|laguna|iceman)|^freepi\//;

/** Other ids some services list a model under. */
const CODENAMES: Record<string, string> = {
  "gemini-neon": "gemini-helium",
  "mimo-2.6-flash": "mimo-v2.6-flash",
};

/** How a provider whose name is its own placeholder model is shown: the model was not proven. */
export const UNKNOWN_MODEL = "Unknown model";

const slug = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/**
 * True when a recorded "model" is only its provider's own name (older Freebuff and DeepAI rows):
 * the provider, not a model. Kept as unproven rather than guessed.
 */
export function isProviderNamedModel(provider: string, model: string): boolean {
  const p = slug(provider);
  return p.length > 0 && slug(model) === p;
}

/** A row's model as reports call it: a provider-named placeholder becomes "Unknown model". */
export function reportedModel(provider: string, model: string): string {
  return isProviderNamedModel(provider, model) ? UNKNOWN_MODEL : model;
}

/** A model's id without the service and tier it was used through, so the same model counts as one
 * wherever it ran: `opencode-go/beam-contributor`, `kilo/reflection/beam:free` and `Beam` are `beam`.
 */
export function modelKey(model: string): string {
  const id = model.trim().toLowerCase();
  const name = (id.split("/").at(-1) || id)
    .replace(/[:_-]free$/, "")
    .replace(/-contributor$/, "")
    .replace(/\s+/g, "-");
  // Some services add the size: `nemotron-3.5-lightning-30b-a3b` is `nemotron-3.5-lightning`.
  const unsized = name.replace(/-\d+b(?:-a\d+b)?$/, "");
  if (BY_LENGTH.some((p) => p.model === unsized)) return unsized;
  // Freebuff slugs menu names ("DeepSeek V4.1 Flash" → deepseek-v4-1-flash) where price rows dot
  // the version: match the same version written with dots.
  const dotted = unsized.replace(/(\d)-(?=\d)/g, "$1.");
  if (BY_LENGTH.some((p) => p.model === dotted)) return dotted;
  return CODENAMES[name] ?? (name || model);
}

/**
 * The list price a model served for free would have, or null when nothing says it is one: ids are
 * matched without their service and tier (`opencode-go/subq-savant-1.4-free`, `kilo/…:free`). A
 * row whose "model" is only its provider's name proves nothing about the model, so it is unpriced.
 */
export function findFreePrice(provider: string, model: string): ModelPrice | null {
  if (PRICED_PROVIDERS.has(provider) || isProviderNamedModel(provider, model)) return null;
  if (slug(model) === slug(UNKNOWN_MODEL)) return null;
  const id = model.trim().toLowerCase();
  const name = modelKey(model);
  const known = BY_LENGTH.find((p) => name === p.model || name.startsWith(`${p.model}-`));
  if (known) return known;
  return FREE_PROVIDERS.has(provider) || FREE_ID.test(id) ? TYPICAL : null;
}
