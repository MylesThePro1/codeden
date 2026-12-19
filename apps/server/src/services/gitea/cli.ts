import type { GiteaLogin } from "./remote";

/** The Gitea command-line tools CodeDen can borrow a login from (§9 Forges). */
export type GiteaCliName = "tea";

/** What a Gitea CLI says about its logins. Never carries a token. */
export type GiteaLogins =
  | { installed: false }
  | { installed: true; logins: GiteaLogin[]; error?: string };

/**
 * One Gitea CLI: CodeDen stores no Gitea token of its own (the keychain fallback aside): it
 * lists the CLI's logins (servers and accounts only) and reads one server's token from the CLI
 * at runtime, when it needs it.
 */
export interface GiteaCli {
  readonly name: GiteaCliName;
  /** The servers and accounts it is logged in to; `installed: false` when it isn't there. */
  logins(): Promise<GiteaLogins>;
  /** The token of `login`, or null when the CLI has none for it. */
  token(login: GiteaLogin): Promise<string | null>;
  /** The command that logs in to `serverUrl`. */
  loginCommand(serverUrl: string): string;
}

/** What to say when no Gitea CLI is installed. */
export function noGiteaCli(serverUrl: string): string {
  return `The Gitea CLI (tea) is not installed. Install it, then run \`tea login add --url ${serverUrl}\` (or set a Gitea token in Settings > Secrets).`;
}
