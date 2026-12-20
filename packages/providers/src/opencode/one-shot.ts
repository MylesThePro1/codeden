import { tmpdir } from "node:os";
import type { RouterRuntime } from "@codeden/contracts";
import type { ResolvedCommand } from "../util/exec";
import { explicitModel } from "../util/model";
import { type OneShotRequest, oneShotSignal, type UtilityModel } from "../utility";
import { isOpenCodeTransportFailure } from "./client";
import { modelRef } from "./config";
import { retryOnDatabaseContention } from "./database";
import { cheapUtilityModel, isFreeModelRef } from "./models";
import { type CatalogPolling, type OcCatalog, readProviderCatalog } from "./ready";
import { routerProviderConfig } from "./routers";
import { OpenCodeServer } from "./server";

/** Empty string = no model chosen in Settings: a free one is picked (`cheapUtilityModel`). */
export const OPENCODE_UTILITY_MODEL = "";

/** How long the shared utility server stays up after its last job before it is closed. */
export const UTILITY_IDLE_CLOSE_MS = 60_000;

export interface OpenCodeUtilityOptions {
  /** How the model lists are polled (tests shorten it). */
  catalog?: CatalogPolling;
  /** How long the server is kept after its last job (tests shorten it). */
  idleCloseMs?: number;
  /** Timeout of each HTTP request to the server (tests shorten it). */
  requestTimeoutMs?: number;
  /** The user's routers, so a utility model on one is known to the shared server. */
  routers?: () => readonly RouterRuntime[];
}

/**
 * One-shot OpenCode call for the utility model (§7.4): a private server answers
 * `POST /api/experimental/generate/text`, a plain text generation with no session, no tools and
 * no MCP servers. That endpoint takes no system prompt, so `system` goes in front of the prompt.
 *
 * One server serves every small job (titles, suggestions, factory classifications) and is
 * closed once it has been idle for a while, instead of one start per job: OpenCode loads its
 * provider and model lists a moment after printing its URL, so the lists are read (and cached)
 * before any request, also for a model chosen in Settings, which would otherwise fail with
 * "Model not found". With no model chosen, the cheapest free model of the default's provider
 * is used; a paid one is never picked for the owner (`cheapUtilityModel`).
 */
export class OpenCodeUtilityModel implements UtilityModel {
  readonly providerId = "opencode";
  readonly defaultModel = OPENCODE_UTILITY_MODEL;

  private server: OpenCodeServer | undefined;
  private starting: Promise<OpenCodeServer> | undefined;
  /** The shared server's settled catalog, read once per server (it drops when it closes). */
  private catalog: OcCatalog | undefined;
  /** Jobs using (or starting) the server now; it closes only when this reaches zero. */
  private jobs = 0;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly resolveExecutable: () => ResolvedCommand | undefined,
    private readonly options: OpenCodeUtilityOptions = {},
  ) {}

  async runOneShot(request: OneShotRequest): Promise<string> {
    const { signal, dispose } = oneShotSignal(request);
    this.jobs++;
    this.cancelIdleClose();
    let used: OpenCodeServer | undefined;
    try {
      const server = await this.acquire();
      used = server;
      const catalog = await this.readCatalog(server, signal);
      const wanted = explicitModel(request.model) ? modelRef(request.model) : undefined;
      // The owner's free-models-only directive: a chosen model runs only when the live catalog
      // reports it free; otherwise the next free model takes over. Never OpenCode's own default
      // (it can be paid), and never a paid model when no free one is listed.
      const model = catalog
        ? wanted && isFreeModelRef(catalog.models, wanted)
          ? wanted
          : cheapUtilityModel(catalog.models, catalog.defaultModel)
        : undefined;
      if (!model) {
        throw new Error(
          "No free OpenCode model is available right now; refusing to run on a paid one. Pick a free model in Settings → Providers, or wait for the free tier to return.",
        );
      }
      const prompt = request.system
        ? `${request.system.trim()}\n\n---\n\n${request.prompt}`
        : request.prompt;
      // A generation OpenCode refused on its busy shared database generated nothing, so the
      // same request is retried (#16).
      const res = await retryOnDatabaseContention(
        () =>
          server.client.post<{ data?: { text?: string } }>(
            "/api/experimental/generate/text",
            { prompt, ...(model ? { model } : {}) },
            signal,
          ),
        undefined,
        signal,
      );
      return (res?.data?.text ?? "").trim();
    } catch (error) {
      // A server that never answered (status 0: a fetch timeout, an aborted catalog read)
      // may be wedged while its process lives (#64): drop it so the next job starts a fresh
      // one. An HTTP answer (a model-level 4xx included) leaves the server in place.
      if (used && isOpenCodeTransportFailure(error)) await this.dropServer(used);
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
      }
      throw error;
    } finally {
      dispose();
      this.release();
    }
  }

  /** The shared server, started on first use; a crashed one is replaced. */
  private acquire(): Promise<OpenCodeServer> {
    if (this.server && !this.server.exited) return Promise.resolve(this.server);
    if (this.server?.exited) {
      this.server = undefined;
      this.catalog = undefined;
    }
    this.starting ??= (async () => {
      const exe = this.resolveExecutable();
      if (!exe) throw new Error("OpenCode is not installed");
      // Servers started together can race the shared database's migration (#16).
      const server = await retryOnDatabaseContention(() =>
        OpenCodeServer.start(exe, {
          cwd: tmpdir(),
          config: routerProviderConfig(this.options.routers?.() ?? []),
          ...(this.options.requestTimeoutMs !== undefined
            ? { requestTimeoutMs: this.options.requestTimeoutMs }
            : {}),
        }),
      );
      this.server = server;
      return server;
    })().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  /**
   * The server's provider and model lists, settling them first (#651, #14). A failed read is
   * not fatal: a chosen model is still sent, and no model means OpenCode's own default.
   */
  private async readCatalog(
    server: OpenCodeServer,
    signal: AbortSignal,
  ): Promise<OcCatalog | undefined> {
    if (this.catalog) return this.catalog;
    try {
      const catalog = await readProviderCatalog(server.client, signal, this.options.catalog);
      // Kept for this server's lifetime (a login or config change shows up on the next one),
      // so a slow or empty list is waited on once, not for every job.
      this.catalog = catalog;
      return catalog;
    } catch (error) {
      if (signal.aborted) throw error;
      return undefined;
    }
  }

  private release(): void {
    this.jobs--;
    if (this.jobs > 0) return;
    const timer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.close();
    }, this.options.idleCloseMs ?? UTILITY_IDLE_CLOSE_MS);
    timer.unref();
    this.idleTimer = timer;
  }

  private cancelIdleClose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  /** Forget a wedged server and close it, so the next job starts a fresh one (#64). */
  private async dropServer(server: OpenCodeServer): Promise<void> {
    if (this.server !== server) return;
    this.cancelIdleClose();
    this.server = undefined;
    this.catalog = undefined;
    await server.close();
  }

  /** Close the shared server now (idle, or the process is going away). */
  async close(): Promise<void> {
    this.cancelIdleClose();
    const server = this.server;
    this.server = undefined;
    this.catalog = undefined;
    await server?.close();
  }
}
