import type { Exec } from "../exec";
import type { SecretStore } from "../secrets";
import { GiteaAuth } from "./auth";
import { GiteaClient } from "./client";
import { GiteaForge } from "./forge";
import { type GiteaRemote, matchGiteaRemote } from "./remote";

export interface GiteaForgesDeps {
  exec: Exec;
  /** The OS keychain, for a `gitea.token` when no CLI login supplies one. */
  secrets?: SecretStore;
  /** Self-hosted servers from settings (the public instances are built in). */
  hosts?: () => readonly string[];
  /** `fetch` for the Gitea API (tests pass a fake Gitea). */
  fetch?: typeof fetch;
}

/**
 * The Gitea servers CodeDen talks to (§9 Forges), one forge per server URL, all with the
 * user's Gitea logins (`tea`, or a keychain token). A project names its server; a token only
 * ever goes to the server it belongs to.
 */
export class GiteaForges {
  readonly auth: GiteaAuth;
  private readonly forges = new Map<string, GiteaForge>();

  constructor(private readonly deps: GiteaForgesDeps) {
    this.auth = new GiteaAuth({
      exec: deps.exec,
      secrets: deps.secrets,
      hosts: deps.hosts,
    });
  }

  forge(serverUrl: string): GiteaForge {
    const key = serverUrl.replace(/\/+$/, "");
    let forge = this.forges.get(key);
    if (!forge) {
      forge = new GiteaForge(
        new GiteaClient({ serverUrl: key, auth: this.auth, fetch: this.deps.fetch }),
      );
      this.forges.set(key, forge);
    }
    return forge;
  }

  /** The repository a remote names on one of the user's Gitea servers, if any. */
  async match(remoteUrl: string | null): Promise<GiteaRemote | null> {
    if (!remoteUrl) return null;
    return matchGiteaRemote(remoteUrl, await this.auth.list());
  }
}
