import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { ResolvedCommand } from "../util/exec";
import { OpenCodeServer, type OpenCodeServerOptions } from "./server";

/**
 * One process shared by every OpenCode session of a runner whose server-start settings match
 * (issue #170). Sessions, their folders, permissions, models and MCP servers stay per-session:
 * an OpenCode server serves many sessions (each names its own directory), so only the server
 * process itself is shared.
 *
 * Each session holds a lease. Closing or suspending one releases its lease; the server is
 * closed when its last lease goes, so one session never stops another. A server that exits
 * (a crash, a wedged process dropped by #64) is replaced on the next acquire, and the sessions
 * it served resume their OpenCode sessions on the new one.
 */
export interface OpenCodeServerLease {
  readonly server: OpenCodeServer;
  /**
   * Drop this session's claim. The server closes when no lease is left. `suspect` marks the
   * server as not to be reused (a transport failure): new sessions start a fresh one while the
   * sessions still on it finish.
   */
  release(options?: { suspect?: boolean }): Promise<void>;
}

interface Generation {
  server: OpenCodeServer;
  leases: Set<Lease>;
  /** Not handed to new sessions (a transport failure, #64). */
  suspect: boolean;
}

interface Entry {
  /** Live servers for this key, oldest first. More than one only when folders collide. */
  generations: Generation[];
  starting?: Promise<Generation>;
}

/** Folder identity for the one-session-per-folder rule: Windows paths ignore case. */
function folderKey(directory: string): string {
  const full = resolve(directory);
  return process.platform === "win32" ? full.toLowerCase() : full;
}

/** A stable identity for everything that must match before two sessions may share a server. */
export function openCodeServerKey(parts: {
  env?: Record<string, string>;
  config?: Record<string, unknown>;
  projectConfig?: Record<string, unknown>;
  requestTimeoutMs?: number;
}): string {
  const identity = {
    env: parts.env ?? {},
    config: parts.config ?? {},
    projectConfig: parts.projectConfig ?? {},
    requestTimeoutMs: parts.requestTimeoutMs ?? null,
  };
  return createHash("sha256").update(canonicalJson(identity)).digest("hex");
}

/** JSON with object keys sorted, so equal settings always stringify the same. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

export class OpenCodeServerPool {
  private readonly entries = new Map<string, Entry>();

  /**
   * A lease on a server for `key`, starting one when none is live. Sessions that ask at the
   * same time share one start.
   *
   * `folder` is set by a session that registers MCP servers at its folder. OpenCode keys
   * runtime MCP servers by folder, so two such sessions in one folder on one server would
   * replace each other's tools and tokens (a delegate child sharing its parent's folder took
   * over the parent's CodeDen tools). Such a session never joins a server that already holds
   * a live session in its folder; it gets another one.
   */
  async acquire(
    key: string,
    executable: ResolvedCommand,
    options: OpenCodeServerOptions,
    folder?: string,
  ): Promise<OpenCodeServerLease> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { generations: [] };
      this.entries.set(key, entry);
    }
    const claim = folder === undefined ? undefined : folderKey(folder);
    for (;;) {
      // A failed start may have dropped the entry while this caller waited on it.
      entry = this.entries.get(key) ?? entry;
      this.entries.set(key, entry);
      const free = entry.generations.find(
        (g) => !g.suspect && !g.server.exited && (claim === undefined || !holdsFolder(g, claim)),
      );
      if (free) return this.lease(key, free, claim);
      if (entry.starting) {
        let started: Generation;
        try {
          started = await entry.starting;
        } catch {
          continue;
        }
        // Lease in the same tick the start settles, before a cancelled starter can let it go.
        if (
          !started.suspect &&
          !started.server.exited &&
          (claim === undefined || !holdsFolder(started, claim))
        ) {
          return this.lease(key, started, claim);
        }
        continue;
      }
      const starting = this.start(key, entry, executable, options);
      entry.starting = starting;
      try {
        return this.lease(key, await starting, claim);
      } finally {
        if (entry.starting === starting) entry.starting = undefined;
        if (!entry.generations.length && !entry.starting) this.entries.delete(key);
      }
    }
  }

  private async start(
    key: string,
    entry: Entry,
    executable: ResolvedCommand,
    options: OpenCodeServerOptions,
  ): Promise<Generation> {
    const server = await OpenCodeServer.start(executable, options);
    const generation: Generation = { server, leases: new Set(), suspect: false };
    // An exited server is never handed out again; its leases still release on their own.
    server.onExit(() => this.retire(key, generation));
    entry.generations.push(generation);
    return generation;
  }

  /** Stop handing out a server; its sessions keep it until they release. */
  private retire(key: string, generation: Generation): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.generations = entry.generations.filter((g) => g !== generation);
    if (!entry.generations.length && !entry.starting) this.entries.delete(key);
  }

  private lease(key: string, generation: Generation, folder?: string): OpenCodeServerLease {
    let released = false;
    const lease: Lease = {
      server: generation.server,
      ...(folder !== undefined ? { folder } : {}),
      release: async (options = {}) => {
        if (released) return;
        released = true;
        generation.leases.delete(lease);
        if (options.suspect) {
          generation.suspect = true;
          this.retire(key, generation);
        }
        if (generation.leases.size > 0) return;
        this.retire(key, generation);
        await generation.server.close();
      },
    };
    generation.leases.add(lease);
    return lease;
  }
}

function holdsFolder(generation: Generation, folder: string): boolean {
  for (const lease of generation.leases) if (lease.folder === folder) return true;
  return false;
}

type Lease = OpenCodeServerLease & { readonly folder?: string };
