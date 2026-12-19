import type { SecretStore } from "../../secrets";

/**
 * The Azure DevOps personal access token: kept in the OS keychain under `azure.token` (set
 * through the secrets API, like `github.token`) and cached in memory. It is never written to
 * a file, logged, or put in an event, error or transcript; the client sends it as the password
 * of an HTTP Basic header and nothing else.
 */
export class AzureDevOpsAuth {
  private cached: string | null = null;

  constructor(private readonly secrets: SecretStore) {}

  /** The saved PAT, or null when none is configured. */
  async token(): Promise<string | null> {
    if (this.cached) return this.cached;
    const value = (await this.secrets.get("azure.token"))?.trim();
    this.cached = value || null;
    return this.cached;
  }

  /** Forget the cached PAT after Azure refused it; the next call reads the keychain again. */
  invalidate(): void {
    this.cached = null;
  }
}
