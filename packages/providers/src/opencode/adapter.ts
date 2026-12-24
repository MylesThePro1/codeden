import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  RouterRuntime,
  SessionOptions,
} from "@codeden/contracts";
import type { ProviderAdapter, ProviderSession, RefreshModelsOptions } from "../adapter";
import { withDataPolicy } from "../data-policy";
import { executableFingerprint, ModelFreshness } from "../freshness";
import { ModelCatalog } from "../models";
import type { ResolvedCommand } from "../util/exec";
import { ensureLocated } from "../util/locate";
import type { UtilityModel } from "../utility";
import { detectOpenCode, OPENCODE_MIN_VERSION } from "./detect";
import { locateOpenCode } from "./locate";
import { fallbackOpenCodeModels, modelEfforts, offered } from "./models";
import { OpenCodeUtilityModel } from "./one-shot";
import { guardPluginDir } from "./plugin";
import { OpenCodeServerPool } from "./pool";
import { type OpenCodeProbe, probeOpenCode } from "./probe";
import { OpenCodeProjectModels } from "./project-models";
import type { CatalogPolling } from "./ready";
import { OpenCodeSession } from "./session";

export const OPENCODE_PROVIDER_ID = "opencode";

/**
 * Honest flags (Principle 5). Steering is OpenCode's `delivery: "steer"`; approvals and the
 * read-only level go through OpenCode's permission requests, decided by CodeDen's policy for
 * every call (so autonomy changes apply live); subagents are child sessions. Skills and custom
 * commands are OpenCode's own lists, reported for the `/` menu: `/<command>` runs the command
 * and `/<skill>` attaches the skill to the prompt (`commands.ts`). Not wired up yet: rollback
 * (OpenCode's revert), fork and plan mode (OpenCode's `plan` agent).
 */
const capabilities: ProviderCapabilities = {
  runnerCredentials: [
    "OPENCODE_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GOOGLE_GENERATIVE_AI_API_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
    "GROQ_API_KEY",
    "XAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "MISTRAL_API_KEY",
  ],
  resume: true,
  steer: true,
  interrupt: true,
  approvals: true,
  userQuestions: true,
  subagents: true,
  rollback: false,
  fork: false,
  images: true,
  planMode: false,
  reasoningEffort: true,
  mcp: true,
  skills: true,
  // Where OpenCode scans a working folder for skills (opencode-commands.ts).
  skillDirs: [".opencode/skills"],
  liveAutonomy: true,
  readOnly: true,
  compact: true,
  projectModels: true,
  // Its server closes while idle and the next message resumes the same session (#4, #99).
  resumable: true,
  // The shared utility server makes a minimal tool-less request to a named model (#80).
  healthProbe: "one-shot",
  // OpenCode moves a timed-out shell command to the background itself, and sessions reach
  // CodeDen's MCP tools for `run_background` (runner-owned trees).
  backgroundShell: true,
};

export interface OpenCodeAdapterOptions {
  executable?: ResolvedCommand;
  /** Max time for a probe (model discovery, detection), server start-up included. */
  probeTimeoutMs?: number;
  /** Skip the env-guard plugin (tests with a fake server). */
  noGuardPlugin?: boolean;
  /**
   * How the provider and model lists are polled until they settle (`readProviderCatalog`), for
   * probes and the utility model; tests with a fake server shorten the settle window.
   */
  catalog?: CatalogPolling;
  /** How long the utility model's shared server is kept after its last job (tests shorten it). */
  utilityIdleMs?: number;
  /**
   * How long a session's server is kept after its last turn before it closes and the next
   * message reopens it (tests shorten it); `0` keeps servers for the session's whole life.
   */
  idleTimeoutMs?: number;
  /** Waits before retrying a step that hit the shared OpenCode database's contention (#16). */
  databaseRetryDelaysMs?: readonly number[];
  /** Timeout of each HTTP request to a session's or the utility server (tests shorten it). */
  requestTimeoutMs?: number;
}

/** How long Zen models are left alone after OpenCode refused one. */
const GO_ACTIVE_MS = 30 * 60_000;

/** OpenCode through shared `opencode serve` servers, over its v2 HTTP API (§7.2, issue #170). */
export class OpenCodeAdapter implements ProviderAdapter {
  readonly id = OPENCODE_PROVIDER_ID;
  readonly displayName = "OpenCode";
  private readonly catalog = new ModelCatalog(fallbackOpenCodeModels());
  private listed = false;
  /** The last list OpenCode reported, before the OpenCode Go rule is applied. */
  private reported: ModelInfo[] = fallbackOpenCodeModels();
  /** Zen is left alone until then: OpenCode refused it because the account's Go is active. */
  private goActiveUntil = 0;
  private readonly freshness = new ModelFreshness();
  private probing: Promise<OpenCodeProbe> | undefined;
  /** One utility model per adapter, so its shared server serves every small job. */
  private utility: OpenCodeUtilityModel | undefined;
  /** The user's routers, pushed by the server (`provider.configure`). */
  private routers: readonly RouterRuntime[] = [];
  /** Lists made with a project's own config (#643), per project. */
  private readonly projectLists = new OpenCodeProjectModels({
    probe: async (exe, projectConfig) =>
      (await probeOpenCode(exe, this.probeOptions(projectConfig))).models,
    global: () => this.catalog.list(),
  });

  constructor(private readonly options: OpenCodeAdapterOptions = {}) {}

  /** The OpenCode servers this runner's sessions share (issue #170). */
  private readonly servers = new OpenCodeServerPool();
  /** Whether this OpenCode has the runtime MCP route; shared sessions register MCP with it. */
  private readonly mcpRuntime: { supported?: boolean } = {};

  /** `opencode`, looked up every time: the runner outlives updates and reinstalls. */
  private executable(): ResolvedCommand | undefined {
    return this.options.executable ?? locateOpenCode();
  }

  /**
   * Before a runner's first session or model list: check the copies once (`ensureLocated`),
   * so `executable()` skips an old or broken one although no detection has run yet.
   */
  private async located(): Promise<void> {
    if (!this.options.executable) await ensureLocated("opencode", OPENCODE_MIN_VERSION);
  }

  /**
   * Finds a working copy (validating each one, so a broken shim never wins), then probes it
   * for providers; the probe also refreshes the models.
   */
  detect(): Promise<ProviderStatus> {
    return detectOpenCode({
      ...(this.options.executable ? { executable: this.options.executable } : {}),
      probe: (exe) => this.probe(exe),
    });
  }

  capabilities(): ProviderCapabilities {
    return { ...capabilities };
  }

  /**
   * The user's routers as custom providers. Their models join the list on the next probe, so
   * the per-project lists (made with each project's own config) are dropped as well.
   */
  configureRouters(routers: readonly RouterRuntime[]): void {
    this.routers = routers;
    this.projectLists.clear();
  }

  models(): ModelInfo[] {
    return this.catalog.list();
  }

  onModelsChanged(listener: () => void): () => void {
    return this.catalog.subscribe(listener);
  }

  /**
   * Load the model list from a short-lived private server (`GET /api/model`; no session, no
   * model call). Shares a probe already running (detection). With `maxAgeMs`, skipped while
   * the list is recent and `opencode` has not changed. Never throws.
   */
  async refreshModels(opts: RefreshModelsOptions = {}): Promise<void> {
    await this.located();
    const exe = this.executable();
    if (!exe) return;
    if (
      opts.maxAgeMs !== undefined &&
      !this.probing &&
      this.freshness.isFresh(executableFingerprint(exe), opts.maxAgeMs)
    ) {
      return;
    }
    await this.probe(exe).catch(() => undefined);
  }

  /**
   * A project's models: OpenCode's list with the project's own `opencode.json` (or `.opencode/`
   * config) layered in, which neither the temp-folder probe nor a worktree sees (#643).
   */
  async projectModels(projectDir: string, opts: { refresh?: boolean } = {}) {
    await this.located();
    const listed = await this.projectLists.list(this.executable(), projectDir, opts);
    // Per-project lists bypass `providerInfo`, so they carry the data-use label (#10) here.
    return {
      ...listed,
      models: withDataPolicy(OPENCODE_PROVIDER_ID, offered(listed.models, this.goActive())),
    };
  }

  private goActive(): boolean {
    return Date.now() < this.goActiveUntil;
  }

  /**
   * OpenCode refused a Zen model because the account's OpenCode Go is active: every Zen
   * model is listed unavailable for a while, so new sessions, fallbacks and switches go
   * elsewhere. Refusals come and go: the first model list after that offers Zen again.
   */
  private noteGoActive(): void {
    if (this.goActive()) return;
    this.goActiveUntil = Date.now() + GO_ACTIVE_MS;
    this.catalog.set(offered(this.reported, true));
    this.projectLists.clear();
  }

  async openSession(
    opts: SessionOptions,
    ctx?: { signal?: AbortSignal },
  ): Promise<ProviderSession> {
    await this.located();
    const executable = this.executable();
    if (!executable) throw new Error("OpenCode is not installed (no `opencode` on PATH)");
    // The project's own list when one was made: it holds the models its config adds.
    const listFor = () =>
      offered(this.projectLists.cached(opts.projectDir) ?? this.catalog.list(), this.goActive());
    const session = new OpenCodeSession(opts, {
      executable,
      servers: this.servers,
      mcpRuntime: this.mcpRuntime,
      ...(this.options.idleTimeoutMs !== undefined
        ? { idleTimeoutMs: this.options.idleTimeoutMs }
        : {}),
      ...(this.options.noGuardPlugin ? {} : { pluginDir: guardPluginDir() }),
      modelEfforts: (model) => modelEfforts(listFor(), model),
      contextWindow: (model) => {
        const list = listFor();
        const id = model ?? list.find((m) => m.isDefault)?.id;
        return list.find((m) => m.id === id)?.contextWindow;
      },
      routers: () => this.routers,
      onGoActive: () => this.noteGoActive(),
      ...(this.options.databaseRetryDelaysMs
        ? { databaseRetryDelaysMs: this.options.databaseRetryDelaysMs }
        : {}),
      ...(this.options.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: this.options.requestTimeoutMs }
        : {}),
      ...(ctx?.signal ? { signal: ctx.signal } : {}),
    });
    try {
      await session.start();
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }

  utilityModel(): UtilityModel {
    this.utility ??= new OpenCodeUtilityModel(() => this.executable(), {
      ...(this.options.catalog ? { catalog: this.options.catalog } : {}),
      ...(this.options.utilityIdleMs !== undefined
        ? { idleCloseMs: this.options.utilityIdleMs }
        : {}),
      ...(this.options.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: this.options.requestTimeoutMs }
        : {}),
      routers: () => this.routers,
    });
    return this.utility;
  }

  private probeOptions(projectConfig?: Record<string, unknown>) {
    return {
      timeoutMs: this.options.probeTimeoutMs,
      routers: this.routers,
      ...(projectConfig ? { projectConfig } : {}),
      ...(this.options.catalog ? { catalog: this.options.catalog } : {}),
    };
  }

  /** One probe at a time; its models replace the catalog. Rejects on failure. */
  private probe(exe: ResolvedCommand): Promise<OpenCodeProbe> {
    this.probing ??= probeOpenCode(exe, this.probeOptions())
      .then(
        (result) => {
          if (result.models.length) this.setModels(result.models, exe);
          else this.discoveryFailed("OpenCode listed no models.");
          return result;
        },
        (error) => {
          const reason = (error instanceof Error ? error.message : String(error)).slice(0, 200);
          this.discoveryFailed(`OpenCode's model list could not be loaded: ${reason}`);
          throw error;
        },
      )
      .finally(() => {
        this.probing = undefined;
      });
    return this.probing;
  }

  private setModels(models: ModelInfo[], from: ResolvedCommand): void {
    this.listed = true;
    this.freshness.confirm(executableFingerprint(from));
    this.reported = models;
    this.catalog.set(offered(models, this.goActive()));
    // A sign-in or a new provider changes every project's list too.
    this.projectLists.clear();
  }

  /** Keep the last real list; without one, say why only the configured default is offered. */
  private discoveryFailed(note: string): void {
    if (!this.listed) {
      this.reported = fallbackOpenCodeModels(note);
      this.catalog.set(offered(this.reported, false));
    }
  }
}
