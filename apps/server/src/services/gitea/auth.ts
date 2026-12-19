import type { Exec } from "../exec";
import type { SecretStore } from "../secrets";
import type { GiteaCli, GiteaCliName } from "./cli";
import { noGiteaCli } from "./cli";
import { configuredLogins, type GiteaLogin } from "./remote";
import { teaCli } from "./tea";

/** A Gitea token. Never logged, persisted or returned by an API. */
export interface GiteaToken {
  value: string;
  /** Where it came from: the Gitea CLI's login, or the OS keychain. */
  source: GiteaCliName | "keychain";
  /** The CLI login's name, or `gitea.token` for the keychain. */
  login: string;
}

export interface GiteaAuthDeps {
  exec: Exec;
  /** The OS keychain: a `gitea.token` secret works when no CLI login does. */
  secrets?: SecretStore;
  /** Self-hosted servers from settings (the public instances are built in). */
  hosts?: () => readonly string[];
  /** The CLIs to try (default: `tea`). */
  clis?: GiteaCli[];
  /** How long the login list and a missing token are remembered (default 30 s). */
  ttlMs?: number;
  now?: () => number;
}

interface Listed {
  cli: GiteaCli | null;
  logins: GiteaLogin[];
  at: number;
}

/**
 * The Gitea servers CodeDen may talk to (§9 Forges). CodeDen stores no Gitea token of its own
 * when a Gitea CLI login can supply one: it lists `tea`'s logins (servers and accounts only) and
 * asks the CLI for a server's token when it needs it. Servers configured in settings (and the
 * public instances) are listed too; for those, a `gitea.token` in the OS keychain is the token.
 * Tokens stay in memory and only ever go to their own server.
 */
export class GiteaAuth {
  private listed: Listed | null = null;
  private readonly tokens = new Map<string, GiteaToken>();
  private readonly misses = new Map<string, { at: number; reason: string }>();
  private reason: string | null = null;
  private readonly clis: GiteaCli[];

  constructor(private readonly deps: GiteaAuthDeps) {
    this.clis = deps.clis ?? [teaCli(deps.exec)];
  }

  /** The user's Gitea servers: CLI logins first, then configured hosts, one per URL. */
  async list(): Promise<GiteaLogin[]> {
    return (await this.read()).logins;
  }

  /** The installed CLI CodeDen uses, or null when there is none. */
  async cli(): Promise<GiteaCliName | null> {
    return (await this.read()).cli?.name ?? null;
  }

  /** The command that logs in to `serverUrl` with the installed CLI (`tea` when there is none). */
  async loginCommand(serverUrl: string): Promise<string> {
    const cli = (await this.read()).cli ?? this.clis[0];
    return cli ? cli.loginCommand(serverUrl) : `tea login add --url ${serverUrl}`;
  }

  /** Forget the logins and misses, so the next look-up asks the CLI (after a new login). */
  reload(): void {
    this.listed = null;
    this.misses.clear();
  }

  /** Why the last lookup found nothing, for the "not connected" state. */
  lastReason(serverUrl?: string): string | null {
    return (serverUrl ? this.misses.get(trimSlash(serverUrl))?.reason : null) ?? this.reason;
  }

  /** The login whose URL is `serverUrl`, if the user still has it. */
  async loginFor(serverUrl: string): Promise<GiteaLogin | null> {
    const wanted = trimSlash(serverUrl);
    return (await this.list()).find((l) => trimSlash(l.url) === wanted) ?? null;
  }

  /** The token for `serverUrl`: the CLI login's, else the keychain's; null when neither has one. */
  async token(serverUrl: string): Promise<GiteaToken | null> {
    const key = trimSlash(serverUrl);
    const cached = this.tokens.get(key);
    if (cached) return cached;
    const miss = this.misses.get(key);
    if (miss && this.now() - miss.at < this.ttl()) return null;
    const { cli } = await this.read();
    const login = await this.loginFor(key);
    if (cli && login) {
      let value: string | null = null;
      try {
        value = await cli.token(login);
      } catch {
        return this.missed(key, `Could not run the Gitea CLI (${cli.name}).`);
      }
      if (value) return this.remembered(key, { value, source: cli.name, login: login.name });
    }
    const fromKeychain = await this.keychainToken();
    if (fromKeychain) {
      return this.remembered(key, {
        value: fromKeychain,
        source: "keychain",
        login: "gitea.token",
      });
    }
    return this.missed(
      key,
      cli
        ? `No ${cli.name} login for ${key} and no Gitea token in the keychain. Run \`${cli.loginCommand(key)}\` or set gitea.token.`
        : noGiteaCli(key),
    );
  }

  /** Forget a token the server rejected (and the login list, which may have changed). */
  invalidate(serverUrl: string, rejected?: GiteaToken): void {
    const key = trimSlash(serverUrl);
    const cached = this.tokens.get(key);
    if (!rejected || cached?.value === rejected.value) this.tokens.delete(key);
    this.misses.delete(key);
    this.listed = null;
  }

  private async keychainToken(): Promise<string | null> {
    try {
      const value = (await this.deps.secrets?.get("gitea.token"))?.trim();
      return value ? value : null;
    } catch {
      return null;
    }
  }

  private remembered(serverUrl: string, token: GiteaToken): GiteaToken {
    this.tokens.set(serverUrl, token);
    this.misses.delete(serverUrl);
    return token;
  }

  private async read(): Promise<Listed> {
    if (this.listed && this.now() - this.listed.at < this.ttl()) return this.listed;
    let found: Listed = { cli: null, logins: [], at: this.now() };
    this.reason = noGiteaCli("https://<server>");
    for (const cli of this.clis) {
      let listed: Awaited<ReturnType<GiteaCli["logins"]>>;
      try {
        listed = await cli.logins();
      } catch {
        this.reason = `Could not run the Gitea CLI (${cli.name}).`;
        continue;
      }
      if (!listed.installed) continue;
      found = { cli, logins: listed.logins, at: this.now() };
      this.reason =
        listed.error ??
        (listed.logins.length === 0
          ? `${cli.name} has no logins. Run \`${cli.loginCommand("https://<server>")}\`.`
          : null);
      break;
    }
    // Configured hosts (and the public instances) are servers too, even without a CLI login:
    // a keychain token can reach them, and detection may suggest them.
    const byUrl = new Map<string, GiteaLogin>();
    for (const login of [...found.logins, ...configuredLogins(this.deps.hosts?.() ?? [])]) {
      const key = trimSlash(login.url).toLowerCase();
      if (!byUrl.has(key)) byUrl.set(key, login);
    }
    this.listed = { ...found, logins: [...byUrl.values()] };
    return this.listed;
  }

  private missed(serverUrl: string, reason: string): null {
    this.misses.set(serverUrl, { at: this.now(), reason });
    return null;
  }

  private ttl(): number {
    return this.deps.ttlMs ?? 30_000;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}
