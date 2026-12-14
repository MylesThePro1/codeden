import type { ProviderSwitchData } from "@codeden/contracts";
import { localDateTime } from "../automations/cron";
import { limitKey } from "../providers/model-choice";

/**
 * A role on a fallback model (§8.1, `settings.providers.autoSwitchOnLimit`): the orchestrator
 * or a PM whose model hit its usage limit runs on another one until the limit resets. Kept
 * with the fallback session's start metadata (`StoredStartMeta.fallback`), so a restart keeps it.
 */
export interface RoleFallback {
  /** The provider the role ran on when it first hit a limit: where it goes back to. */
  home: string;
  /** The model `home` ran (null: its default), restored when the role goes back. */
  homeModel?: string | null;
  /**
   * When `home`'s limit resets. Null: the provider didn't say, so the role stays on the fallback
   * until its provider setting is changed.
   */
  until: string | null;
  /**
   * Models that hit their limit since the role left `home`, keyed `provider/model` (or the
   * provider alone for a provider-wide limit), with the time each is skipped until, so a second
   * limit never moves the role onto a model still at its own.
   */
  limited: Record<string, string>;
}

/** How long after a usage limit resets the role goes back (as agent sessions' retries wait). */
export const LIMIT_RESET_MARGIN_MS = 60_000;
/** A limit without a reset time keeps its model out of the fallbacks for this long. */
const UNKNOWN_RESET_MS = 60 * 60_000;

/** Whether the limit that moved the role away has reset, so its next turn goes back. */
export function limitReset(fallback: RoleFallback, now: number): boolean {
  if (!fallback.until) return false;
  const at = Date.parse(fallback.until);
  return Number.isFinite(at) && at + LIMIT_RESET_MARGIN_MS <= now;
}

/**
 * The fallback state after `provider`/`model` hit its limit (until `retryAt`, when it said),
 * given the state of the session it happened on (null when that one ran on the role's own
 * model). The model that just failed is always skipped for a while, also when the reset time it
 * gave has already passed (a stale one), so the role never "falls back" onto the model at its
 * limit. Only that model is skipped: another model of the same provider stays usable.
 */
export function afterLimit(
  earlier: RoleFallback | null,
  provider: string,
  model: string | null,
  retryAt: string | null,
  now: number,
): RoleFallback {
  const known = retryAt && Number.isFinite(Date.parse(retryAt)) ? retryAt : null;
  const limited: Record<string, string> = {};
  for (const [key, until] of Object.entries(earlier?.limited ?? {})) {
    if (Date.parse(until) > now) limited[key] = until;
  }
  const ahead = known && Date.parse(known) > now ? known : null;
  limited[limitKey(provider, model)] = ahead ?? new Date(now + UNKNOWN_RESET_MS).toISOString();
  return {
    home: earlier?.home ?? provider,
    homeModel: earlier ? (earlier.homeModel ?? null) : model,
    until: earlier ? earlier.until : known,
    limited,
  };
}

/** "Orchestrator" or "PM", to start a sentence about the role. */
export const roleName = (role: "orchestrator" | "pm") => (role === "pm" ? "PM" : "Orchestrator");

/** The provider and model a fallback goes back to, for notices. */
export function pickHome(fallback: RoleFallback | null): {
  home?: string;
  homeModel?: string | null;
} {
  return fallback ? { home: fallback.home, homeModel: fallback.homeModel ?? null } : {};
}

/**
 * The line shown in the role's chat and the inbox. `names` are the models' names for people
 * (`from`, `to` and, for a reset, the model whose limit reset).
 */
export function switchText(
  data: ProviderSwitchData,
  names: { from: string; to: string; home?: string },
  tz: string,
): string {
  const until = data.retryAt ? ` (until ${localDateTime(new Date(data.retryAt), tz)})` : "";
  switch (data.reason) {
    case "usage_limit":
      return `Switched from ${names.from} to ${names.to}: ${names.from} hit its usage limit${until}.`;
    case "limit_reset":
      return `Switched back from ${names.from} to ${names.to}: ${names.home ?? names.to}'s usage limit has reset.`;
    case "no_fallback":
      return `${names.from} hit its usage limit${until} and no other model is ready to take over, so nothing was switched. The message stays queued and is tried again after the limit resets; sign in to another provider (Settings → Providers) to switch now.`;
  }
}
