import { and, eq } from "drizzle-orm";
import { retryOnDatabaseBusy } from "../../db/busy";
import type { Db } from "../../db/client";
import { providerBackoffs } from "../../db/schema";

/**
 * The factory's back-off after a session failed because of its provider or model (§10.1,
 * Provider availability), kept in `provider_backoffs` so a restart doesn't try it again at
 * once. `ProviderAvailability` reads it on start and writes every change through.
 */

/** Why a provider or model is skipped for new factory work, and until when. */
export interface ProviderBackoff {
  reason: string;
  /** Until when; for a sign-in failure, the safety re-try (the back-off ends on a new login). */
  until: string;
  /** A sign-in failure: skipped until the login changes, or the safety re-try. */
  signin: boolean;
  /** For a sign-in failure: the login detection reported when it failed (null: not yet seen). */
  login: string | null;
  failedAt: string;
}

/** What a back-off is for: a whole provider (no model) or one of its models. */
export interface BackoffTarget {
  provider: string;
  model?: string | null;
}

/** The key a back-off is kept under: provider and model together, or the provider alone. */
export function backoffKey(target: BackoffTarget): string {
  return target.model ? `${target.provider}::${target.model}` : target.provider;
}

/** Split a back-off key back into its provider and model (null: the whole provider). */
export function splitBackoffKey(key: string): { provider: string; model: string | null } {
  const at = key.indexOf("::");
  return at < 0
    ? { provider: key, model: null }
    : { provider: key.slice(0, at), model: key.slice(at + 2) };
}

export class ProviderBackoffStore {
  constructor(private readonly db: Db) {}

  all(): Map<string, ProviderBackoff> {
    const rows = this.db.select().from(providerBackoffs).all();
    return new Map(rows.map(({ provider, model, ...b }) => [backoffKey({ provider, model }), b]));
  }

  put(target: BackoffTarget, backoff: ProviderBackoff): void {
    const provider = target.provider;
    const model = target.model ?? "";
    retryOnDatabaseBusy(() =>
      this.db
        .insert(providerBackoffs)
        .values({ provider, model, ...backoff })
        .onConflictDoUpdate({
          target: [providerBackoffs.provider, providerBackoffs.model],
          set: backoff,
        })
        .run(),
    );
  }

  remove(target: BackoffTarget): void {
    retryOnDatabaseBusy(() =>
      this.db
        .delete(providerBackoffs)
        .where(
          and(
            eq(providerBackoffs.provider, target.provider),
            eq(providerBackoffs.model, target.model ?? ""),
          ),
        )
        .run(),
    );
  }
}
