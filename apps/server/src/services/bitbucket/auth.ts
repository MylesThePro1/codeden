import type { BitbucketTokenSource } from "@codeden/contracts";
import type { SecretStore } from "../secrets";

/** A resolved token. Never logged, persisted or returned by an API. */
export interface BitbucketToken {
  value: string;
  source: BitbucketTokenSource;
}

export interface BitbucketAuthDeps {
  secrets: SecretStore;
  /** How long a missing token is remembered before the keychain is asked again (default 30 s). */
  missRetryMs?: number;
  now?: () => number;
}

/**
 * The Bitbucket Cloud token: one the user stored in the OS keychain (`bitbucket.token`), read
 * at runtime. There is no official Bitbucket CLI to delegate to like `gh`, so the keychain is
 * the only source in this slice. Cached in memory; `invalidate()` after a 401 makes the next
 * call ask again, so a replaced token is picked up without a restart.
 */
export class BitbucketAuth {
  private cached: BitbucketToken | null = null;
  private missAt = 0;
  private pending: Promise<BitbucketToken | null> | null = null;
  private reason: string | null = null;

  constructor(private readonly deps: BitbucketAuthDeps) {}

  /** The current token, or null when Bitbucket is not connected. */
  async token(): Promise<BitbucketToken | null> {
    if (this.cached) return this.cached;
    const now = this.deps.now?.() ?? Date.now();
    if (this.missAt && now - this.missAt < (this.deps.missRetryMs ?? 30_000)) return null;
    this.pending ??= this.resolve().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** Forget the cached token (after a 401). */
  invalidate(): void {
    this.cached = null;
    this.missAt = 0;
  }

  /** Why the last lookup found no token, for the "not connected" state. */
  lastReason(): string | null {
    return this.reason;
  }

  private async resolve(): Promise<BitbucketToken | null> {
    let token: BitbucketToken | null = null;
    try {
      const value = (await this.deps.secrets.get("bitbucket.token"))?.trim();
      if (value) token = { value, source: "keychain" };
    } catch {
      token = null;
    }
    if (token) {
      this.cached = token;
      this.missAt = 0;
      this.reason = null;
    } else {
      this.missAt = this.deps.now?.() ?? Date.now();
      this.reason = "Bitbucket is not connected. Add a Bitbucket token in Settings.";
    }
    return token;
  }
}
