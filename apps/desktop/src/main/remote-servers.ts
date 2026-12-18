import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  type AddRemoteServerRequest,
  type AddRemoteServerResult,
  REMOTE_SERVERS_MAX,
  RemoteServer,
  type RemoteServerHealth,
  type RemoteServersState,
} from "@codeden/contracts";
import { z } from "zod";
import { parseServerEndpoint } from "./remote-endpoint";
import { checkServerHealth, type ServerHealth } from "./remote-health";

/**
 * The other CodeDen servers the desktop app can open (§17). Connection details live in
 * `<home>/desktop/servers.json`; a server's token, when there is one, lives in the OS keychain
 * (never in that file, a log or an event), the same pattern the server's own secret store uses.
 */

/** Where a saved server's token is kept. `memory` means the OS keychain was unavailable. */
export interface ServerSecrets {
  readonly backend: "keyring" | "memory";
  get(id: string): Promise<string | null>;
  set(id: string, token: string): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Keychain entries are per server, under the app's own service name. */
const KEYRING_SERVICE = "codeden-desktop";
const account = (id: string) => `server-${id}`;

interface KeyringEntry {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deletePassword(): Promise<boolean>;
}
type EntryCtor = new (service: string, account: string) => KeyringEntry;

/** Tokens in the OS keychain (Credential Manager, Keychain, Secret Service), or memory. */
export async function createServerSecrets(log?: (message: string) => void): Promise<ServerSecrets> {
  try {
    const mod = (await import("@napi-rs/keyring")) as unknown as { AsyncEntry: EntryCtor };
    const Entry = mod.AsyncEntry;
    return {
      backend: "keyring",
      get: (id) => new Entry(KEYRING_SERVICE, account(id)).getPassword(),
      set: async (id, token) => {
        await new Entry(KEYRING_SERVICE, account(id)).setPassword(token);
      },
      delete: async (id) => {
        await new Entry(KEYRING_SERVICE, account(id)).deletePassword();
      },
    };
  } catch (error) {
    log?.(`servers: no OS keychain, saved tokens last until quit: ${String(error)}`);
    return new MemoryServerSecrets();
  }
}

/** Tokens for this run only: tests, and machines without a usable keychain. */
export class MemoryServerSecrets implements ServerSecrets {
  readonly backend = "memory" as const;
  private readonly values = new Map<string, string>();
  async get(id: string): Promise<string | null> {
    return this.values.get(id) ?? null;
  }
  async set(id: string, token: string): Promise<void> {
    this.values.set(id, token);
  }
  async delete(id: string): Promise<void> {
    this.values.delete(id);
  }
}

const ServersFile = z.object({
  schemaVersion: z.literal(1).default(1),
  servers: z.array(RemoteServer).max(REMOTE_SERVERS_MAX).default([]),
});

export interface RemoteServersOptions {
  /** `<home>/desktop/servers.json`: connection details only, never a token. */
  file: string;
  secrets: ServerSecrets;
  /** The `/api/health` check; tests script it. */
  health?: (url: string) => Promise<ServerHealth>;
  now?: () => Date;
  id?: () => string;
  log?: (message: string) => void;
}

/** A saved server to open, with the only token it may get: its own, and only over loopback. */
export interface RemoteTarget {
  server: RemoteServer;
  url: string;
  token: string | null;
}

export class RemoteServers {
  private servers: RemoteServer[];
  private readonly health = new Map<string, RemoteServerHealth>();
  private timer: NodeJS.Timeout | undefined;
  private checking: Promise<void> | undefined;

  constructor(private readonly opts: RemoteServersOptions) {
    this.servers = readServers(opts.file, opts.log);
  }

  list(): RemoteServer[] {
    return [...this.servers];
  }

  find(id: string): RemoteServer | undefined {
    return this.servers.find((server) => server.id === id);
  }

  token(id: string): Promise<string | null> {
    return this.opts.secrets.get(id);
  }

  /** The saved servers with their last health, for the menu and Settings. */
  async state(): Promise<RemoteServersState> {
    const servers = await Promise.all(
      this.servers.map(async (server) => {
        const parsed = parseServerEndpoint(server.url);
        return {
          ...server,
          health: this.health.get(server.id) ?? {
            reachable: false,
            version: null,
            checkedAt: null,
          },
          hasToken: (await this.opts.secrets.get(server.id)) !== null,
          warning: parsed.ok ? parsed.endpoint.warning : null,
        };
      }),
    );
    return { servers, secrets: this.opts.secrets.backend };
  }

  /** What a window for this server loads: the URL again checked, and a token only over loopback. */
  async target(id: string): Promise<RemoteTarget | null> {
    const server = this.find(id);
    if (!server) return null;
    const parsed = parseServerEndpoint(server.url);
    if (!parsed.ok) return null;
    const token = parsed.endpoint.loopback ? await this.token(id) : null;
    return { server, url: parsed.endpoint.url, token };
  }

  async add(input: AddRemoteServerRequest): Promise<AddRemoteServerResult> {
    const parsed = parseServerEndpoint(input.url);
    if (!parsed.ok) return { ok: false, code: "invalid", problem: parsed.problem };
    const endpoint = parsed.endpoint;
    if (this.servers.length >= REMOTE_SERVERS_MAX) {
      return {
        ok: false,
        code: "limit",
        problem: `The app holds at most ${REMOTE_SERVERS_MAX} other servers.`,
      };
    }
    if (this.servers.some((server) => server.url === endpoint.url)) {
      return { ok: false, code: "duplicate", problem: "That server is already in the list." };
    }
    if (input.token !== undefined && !endpoint.loopback) {
      return {
        ok: false,
        code: "token_not_loopback",
        problem:
          "The install token works only on the server's own computer (a tunnel to its local address). On another machine, sign in with that server's password in its window.",
      };
    }
    const health = await this.check(endpoint.url);
    if (!health.reachable) {
      return { ok: false, code: "unreachable", problem: health.problem ?? "It did not answer." };
    }
    const server: RemoteServer = {
      id: this.opts.id?.() ?? randomUUID(),
      name: input.name.trim(),
      url: endpoint.url,
      createdAt: this.now(),
    };
    this.servers.push(server);
    try {
      this.save();
    } catch (error) {
      this.servers.pop();
      this.opts.log?.(`servers: could not save the list: ${String(error)}`);
      return { ok: false, code: "storage", problem: "Could not save the server list." };
    }
    this.health.set(server.id, {
      reachable: true,
      version: health.version,
      checkedAt: this.now(),
    });
    if (input.token !== undefined) await this.opts.secrets.set(server.id, input.token);
    return {
      ok: true,
      server: {
        ...server,
        health: this.health.get(server.id) as RemoteServerHealth,
        hasToken: input.token !== undefined,
        warning: endpoint.warning,
      },
    };
  }

  async remove(id: string): Promise<boolean> {
    const index = this.servers.findIndex((server) => server.id === id);
    if (index === -1) return false;
    const [removed] = this.servers.splice(index, 1);
    try {
      this.save();
    } catch (error) {
      if (removed) this.servers.splice(index, 0, removed);
      this.opts.log?.(`servers: could not save the list: ${String(error)}`);
      return false;
    }
    this.health.delete(id);
    await this.opts.secrets.delete(id);
    return true;
  }

  /** Check every saved server now, then every `intervalMs` (the menu and Settings show it). */
  start(intervalMs = 60_000): void {
    void this.checkAll();
    this.timer = setInterval(() => void this.checkAll(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async checkAll(): Promise<void> {
    this.checking ??= Promise.all(
      this.servers.map(async (server) => {
        const health = await this.check(server.url).catch(
          (): ServerHealth => ({ reachable: false, version: null, problem: "The check failed." }),
        );
        // Removed while checking: don't put its status back.
        if (!this.servers.some((saved) => saved.id === server.id)) return;
        this.health.set(server.id, {
          reachable: health.reachable,
          version: health.version,
          checkedAt: this.now(),
        });
      }),
    ).then(() => {
      this.checking = undefined;
    });
    await this.checking;
  }

  private check(url: string): Promise<ServerHealth> {
    return (this.opts.health ?? checkServerHealth)(url);
  }

  private now(): string {
    return (this.opts.now?.() ?? new Date()).toISOString();
  }

  private save(): void {
    mkdirSync(dirname(this.opts.file), { recursive: true });
    const temp = `${this.opts.file}.${process.pid}.tmp`;
    writeFileSync(
      temp,
      `${JSON.stringify({ schemaVersion: 1, servers: this.servers }, null, 2)}\n`,
      {
        mode: 0o600,
      },
    );
    renameSync(temp, this.opts.file);
  }
}

function readServers(file: string, log?: (message: string) => void): RemoteServer[] {
  try {
    const parsed = ServersFile.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) {
      log?.("servers: ignoring an invalid server list");
      return [];
    }
    return parsed.data.servers;
  } catch {
    return [];
  }
}
