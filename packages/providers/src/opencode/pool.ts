import { createHash } from "node:crypto";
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
  current?: Generation;
  starting?: Promise<Generation>;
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
   * A lease on the server for `key`, starting one when none is live. Sessions that ask at the
   * same time share one start (never two servers for one key).
   */
  async acquire(
    key: string,
    executable: ResolvedCommand,
    options: OpenCodeServerOptions,
  ): Promise<OpenCodeServerLease> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {};
      this.entries.set(key, entry);
    }
    const current = entry.current;
    if (current && !current.suspect && !current.server.exited) return this.lease(key, current);
    if (entry.starting) return this.lease(key, await entry.starting);
    const starting = (async (): Promise<Generation> => {
      const server = await OpenCodeServer.start(executable, options);
      const generation: Generation = { server, leases: new Set(), suspect: false };
      // An exited server is never handed out again; its leases still release on their own.
      server.onExit(() => {
        if (entry.current === generation) entry.current = undefined;
      });
      entry.current = generation;
      return generation;
    })().finally(() => {
      entry.starting = undefined;
      if (!entry.current) this.entries.delete(key);
    });
    entry.starting = starting;
    return this.lease(key, await starting);
  }

  private lease(key: string, generation: Generation): OpenCodeServerLease {
    let released = false;
    const lease: Lease = {
      server: generation.server,
      release: async (options = {}) => {
        if (released) return;
        released = true;
        generation.leases.delete(lease);
        const entry = this.entries.get(key);
        if (options.suspect) {
          generation.suspect = true;
          if (entry?.current === generation) entry.current = undefined;
        }
        if (generation.leases.size > 0) return;
        if (entry?.current === generation) entry.current = undefined;
        if (entry && !entry.current && !entry.starting) this.entries.delete(key);
        await generation.server.close();
      },
    };
    generation.leases.add(lease);
    return lease;
  }
}

type Lease = OpenCodeServerLease;
