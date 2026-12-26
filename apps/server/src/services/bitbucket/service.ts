import {
  BITBUCKET_CAPABILITIES,
  type BitbucketCapabilities,
  type GithubConnection,
  type GithubSyncStatus,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import { errorMessage, ServiceError } from "../errors";
import { GithubStore } from "../github/store";
import type { ProjectService } from "../projects/project-service";
import type { SecretStore } from "../secrets";
import { BitbucketAuth } from "./auth";
import { BitbucketClient } from "./client";
import { BitbucketSync } from "./sync";

export interface BitbucketServiceDeps {
  db: Db;
  store: EventStore;
  projects: ProjectService;
  secrets: SecretStore;
  /** `fetch` and the API base URL (tests point them at a fake Bitbucket). */
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Poll intervals (ms): idle (default 60 s) and while a session PR is open (default 15 s). */
  idleIntervalMs?: number;
  activeIntervalMs?: number;
  /** Reschedule jitter override for tests. */
  syncJitterMs?: (projectId: string, sequence: number, windowMs: number) => number;
  log?: (message: string) => void;
}

interface BbUser {
  nickname?: string | null;
  username?: string | null;
  display_name?: string | null;
}

/**
 * Bitbucket Cloud for CodeDen (§9): connection state, read-only sync of issues, PRs and checks
 * into the existing projections, and what this slice can and cannot read. Every method that
 * needs Bitbucket fails with `409 bitbucket_not_connected` without a token; list reads never
 * fail for that reason (they return the projection and the state).
 */
export class BitbucketService {
  readonly auth: BitbucketAuth;
  readonly client: BitbucketClient;
  readonly data: GithubStore;
  readonly sync: BitbucketSync;
  private login: { value: string; token: string } | null = null;

  constructor(deps: BitbucketServiceDeps) {
    this.auth = new BitbucketAuth({ secrets: deps.secrets });
    this.client = new BitbucketClient({
      auth: this.auth,
      fetch: deps.fetch,
      baseUrl: deps.baseUrl,
    });
    this.data = new GithubStore(deps.db);
    this.sync = new BitbucketSync({
      client: this.client,
      store: this.data,
      db: deps.db,
      events: deps.store,
      projects: () => deps.projects.list(),
      idleIntervalMs: deps.idleIntervalMs,
      activeIntervalMs: deps.activeIntervalMs,
      jitterMs: deps.syncJitterMs,
      log: deps.log,
    });
  }

  start(opts: { sync?: boolean } = {}): void {
    if (opts.sync !== false) this.sync.start();
  }

  stop(): void {
    this.sync.stop();
  }

  /** What this slice reads from Bitbucket, with the gaps named. */
  capabilities(): BitbucketCapabilities {
    return BITBUCKET_CAPABILITIES;
  }

  /** Whether Bitbucket is reachable with the keychain token (never returns the token). */
  async connection(): Promise<GithubConnection> {
    const token = await this.auth.token();
    if (!token) {
      return {
        connected: false,
        source: null,
        login: null,
        message: this.auth.lastReason() ?? "Bitbucket is not connected",
      };
    }
    if (this.login?.token !== token.value) {
      try {
        const user = await this.client.get<BbUser>("/user");
        const login = user.nickname ?? user.username ?? user.display_name ?? null;
        if (login) this.login = { value: login, token: token.value };
      } catch (error) {
        const message = error instanceof ServiceError ? error.message : errorMessage(error);
        return { connected: false, source: token.source, login: null, message };
      }
    }
    return {
      connected: true,
      source: token.source,
      login: this.login?.value ?? null,
      message: null,
    };
  }

  syncStatus(projectId: string): GithubSyncStatus {
    return this.sync.status(projectId);
  }

  async syncNow(projectId: string): Promise<void> {
    await this.sync.syncProject(projectId);
  }
}
