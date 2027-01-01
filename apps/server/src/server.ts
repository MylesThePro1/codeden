import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  CODEDEN_VERSION,
  HOME_RUNNER_ID,
  type ServerLock,
  TerminalQuery,
} from "@codeden/contracts";
import { ImageEngineRegistry } from "@codeden/providers";
import { createAdaptorServer, upgradeWebSocket } from "@hono/node-server";
import { Hono } from "hono";
import { WebSocketServer } from "ws";
import { contentSecurityPolicy } from "./content-security";
import { type Database, openDatabase } from "./db/client";
import { EventStore } from "./events/store";
import type { ExecutionBackend } from "./execution/backend";
import { DockerBackend } from "./execution/docker/backend";
import { SandboxService } from "./execution/sandboxes";
import { SshBackend } from "./execution/ssh";
import { UpstashBackend } from "./execution/upstash";
import { writeJsonFile } from "./json-file";
import { createMcpHandler } from "./mcp/endpoint";
import { NetworkAccess } from "./network/access";
import type { InterfaceMap } from "./network/addresses";
import { HttpListener } from "./network/listener";
import { RemoteAccessStore } from "./network/store";
import { ensureHome, ensureWorktreesRoot, type HomePaths, resolveWorktrees } from "./paths";
import { BROWSER_LOOPBACK_ONLY_PATHS, mountBrowserSockets } from "./realtime/browser-routes";
import { WsHub } from "./realtime/hub";
import { TerminalBridge } from "./realtime/terminals";
import { createRemoteMcpHandler } from "./remote/mcp";
import { RemoteAgentStore } from "./remote/store";
import { createApi } from "./routes/api";
import { findWebDir, mountWeb } from "./routes/static";
import type { RunnerClient } from "./runner/client";
import { RunnerHub } from "./runner/hub";
import {
  defaultRunnerLaunch,
  type RunnerLaunchConfig,
  type RunnerStartTimeouts,
  runnerLaunchProblem,
} from "./runner/launcher";
import { isRemoteRequest, loopbackOrigins, securityMiddleware } from "./security";
import { type AppServices, createServices, type ServicesOptions } from "./services/container";
import { type Exec, runTool } from "./services/exec";
import { FILE_RESET_NOTICES, reportFileReset } from "./services/file-reset-notice";
import { yieldToEventLoop } from "./services/maintenance/cooperative";
import { RequestPace } from "./services/maintenance/request-pace";
import { routerRuntime } from "./services/routers/router-service";
import { SearchBackfill } from "./services/search/backfill";
import { createSecretStore, MemorySecretStore, type SecretStore } from "./services/secrets";
import { sessionWorkdir } from "./services/sessions/workdir";
import type { Locate } from "./services/setup/tool-lookup";
import type { UtilityService } from "./services/utility";
import { SettingsStore } from "./settings-store";

export interface StartServerOptions {
  /**
   * Port to listen on: 127.0.0.1, or 0.0.0.0 while network access is on (§15.1). 0 picks a
   * free port; a later switch keeps the port.
   */
  port: number;
  /** Data directory (`~/.codeden` by default; resolve it with `resolveHome`). */
  dataDir: string;
  /** Per-install token required on every request (§15). */
  token: string;
  /**
   * How to start the runner. `undefined` = auto-detect (bundle or monorepo source),
   * `false` = don't use a runner (tests, UI-only work).
   */
  runner?: RunnerLaunchConfig | false;
  /** How long to wait for a runner this server spawns (tests shorten the slow-start note). */
  runnerStartTimeouts?: RunnerStartTimeouts;
  /**
   * No command to the runner gives up sooner than this (tests on a busy machine raise it above
   * the product's 5-30 s deadlines). Default: each command's own deadline.
   */
  runnerRequestTimeoutFloorMs?: number;
  /** Load the scripted Fake provider in the runner (development and tests). */
  enableFakeProvider?: boolean;
  /** Also load the second scripted Fake provider (`fake-alt`, tests for cross-provider delegation #88). */
  enableFakeAltProvider?: boolean;
  /** Cross-provider delegation timings/cap (#88); tests shorten the stall thresholds. */
  delegate?: ServicesOptions["delegate"];
  /**
   * Load the real Claude Code, Codex and OpenCode adapters in a runner this server starts.
   * Default true, unless `CODEDEN_BUILTIN_PROVIDERS=0` (the server test suite sets it).
   */
  builtinProviders?: boolean;
  /**
   * Run OpenCode from this executable in a runner this server starts (`--opencode`): an
   * install outside PATH, or the fake OpenCode in tests.
   */
  openCodeExecutable?: string;
  /** Built web assets to serve; auto-detected when omitted. */
  webDir?: string;
  /** Extra allowed origins, e.g. the Vite dev server. */
  allowedOrigins?: string[];
  /** Drizzle migrations folder; auto-detected when omitted. */
  migrationsDir?: string;
  /** Wait for the runner handshake before resolving. Default false. */
  waitForRunner?: boolean;
  /** Called before scheduling shutdown requested through the API. */
  onShutdownStart?: () => void;
  /** Called after an API-requested shutdown finishes (the host exits the process). */
  onShutdownRequest?: (exitCode: number) => void;
  /** Secret storage: the OS keychain by default; `"memory"` for tests. */
  secrets?: SecretStore | "memory";
  /** Utility-model jobs (§7.4); one-shots through the runner's providers by default. */
  utility?: UtilityService;
  /** Runs CLI tools (detection, git); injectable for tests. */
  exec?: Exec;
  /** Finds claude, codex, gh and glab for the setup checks; injectable for tests. */
  locate?: Locate;
  /**
   * Picks up PATH changes before a setup re-check (default: the Windows registry's `Path`).
   * Tests that pin PATH pass a no-op.
   */
  refreshPath?: () => Promise<unknown>;
  /** User home for provider config files and the default clone folder. */
  userHome?: string;
  /** Where clones go by default (`~/codeden-projects`). */
  projectsDir?: string;
  /** How long `ask_user` waits for an answer before returning "pending" (default 4 min). */
  askUserWaitMs?: number;
  /** Batching window for live UI updates (default 40ms). */
  realtimeFlushMs?: number;
  /**
   * Image engines for `generate_image` (§12.5). Default: Codex, Gemini and OpenAI, or none
   * when built-in providers are off (`CODEDEN_BUILTIN_PROVIDERS=0`, the server test suite).
   */
  imageEngines?: ImageEngineRegistry;
  /** Cloud voice API base URLs (tests). */
  voice?: { elevenLabsBaseUrl?: string; openAiBaseUrl?: string };
  /** Local Whisper downloads and runtime (tests). */
  localStt?: ServicesOptions["localStt"];
  /** Local Kokoro downloads and runtime (tests). */
  localTts?: ServicesOptions["localTts"];
  /** Orchestration seams and timings (§8): GitHub/automation ports, wake debounce, ask_pm wait. */
  orchestration?: ServicesOptions["orchestration"];
  /**
   * GitHub (§9): API transport and poll intervals for tests, and `sync: false` to skip
   * background polling (default on unless `CODEDEN_GITHUB_SYNC=0`).
   */
  github?: ServicesOptions["github"] & { sync?: boolean };
  /** Automations (§10): clock, scheduler timings and file rescans for tests. */
  automations?: ServicesOptions["automations"];
  /** Factory loop (§10.1): tick interval, background ticking, a scripted GitHub for tests. */
  factory?: ServicesOptions["factory"];
  /** Run first-run detection in the background on launch (default true). */
  checkSetupOnStart?: boolean;
  /**
   * How the hosting process was started and how it restarts into another CodeDen version
   * (§16). The `codeden` CLI passes it; without it the server counts as running from source.
   */
  selfUpdate?: ServicesOptions["selfUpdate"];
  /** Update check transport and interval (tests). */
  updates?: ServicesOptions["updates"];
  /** Worktree cleanup clock and sweep timings (tests). */
  worktreeCleanup?: ServicesOptions["worktreeCleanup"];
  /** Cold archive retention and pass timings (tests). */
  sessionArchive?: ServicesOptions["sessionArchive"];
  /** Automatic retry waits (tests). */
  autoRetry?: ServicesOptions["autoRetry"];
  /** Shared turn limit seams (tests): the machine reading and how often it is retried. */
  turnLimit?: ServicesOptions["turnLimit"];
  /** Machine pressure seams (tests): the reading and sampling timings. */
  machinePressure?: ServicesOptions["machinePressure"];
  /** Auto-compact waits (tests). */
  autoCompact?: ServicesOptions["autoCompact"];
  /** Chat bridge deliveries (tests): HTTP, interval and clock. */
  chatBridge?: ServicesOptions["chatBridge"];
  /** Clone URLs and brokered git credentials for sandbox runners (tests inject one). */
  gitBroker?: ServicesOptions["gitBroker"];
  /**
   * Execution backends for projects whose sessions run in sandboxes (`docs/remote-runners.md`
   * §5): Docker through the `docker` CLI by default; tests script one.
   */
  executionBackends?: { docker?: ExecutionBackend; box?: ExecutionBackend; ssh?: ExecutionBackend };
  /** How long a new sandbox's runner may take to answer (default 2 minutes). */
  sandboxConnectTimeoutMs?: number;
  /** Network interfaces for the address list (tests). */
  networkInterfaces?: () => InterfaceMap;
  /** How many sessions may open at once per runner (#5); the machine's size by default. */
  parallelStarts?: number;
  log?: (message: string) => void;
}

export interface RunningServer {
  port: number;
  /** Base URL, e.g. `http://127.0.0.1:4317`. */
  url: string;
  /** URL that authenticates the browser on first load. */
  launchUrl: string;
  paths: HomePaths;
  store: EventStore;
  database: Database;
  services: AppServices;
  /** The home runner's client (none when the runner is off). */
  runner: RunnerClient | undefined;
  /** Every runner the server drives, and which one serves each session. */
  runners: RunnerHub;
  /** Network access (§15.1): the switch, password, remote sessions and the listener binding. */
  network: NetworkAccess;
  /** Stop listening and disconnect from the runner (which keeps running). */
  close(opts?: { stopRunner?: boolean }): Promise<void>;
}

/**
 * Start the CodeDen server (§4.1). This is the only entry point; it imports nothing
 * platform-specific so a desktop shell can host it later (§17).
 */
export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
  const paths = ensureHome(opts.dataDir);
  // A separate SQLite writer lock protects scheduling and migrations without
  // holding a transaction on the event log. Process death releases the lock.
  const owner = new DatabaseSync(`${paths.db}.owner`);
  try {
    owner.exec("BEGIN IMMEDIATE");
  } catch {
    owner.close();
    throw new Error("CodeDen could not claim this server home. Check for another running server.");
  }
  try {
    return await startOwnedServer(opts, paths, owner);
  } catch (error) {
    owner.close();
    throw error;
  }
}
async function startOwnedServer(
  opts: StartServerOptions,
  paths: ReturnType<typeof ensureHome>,
  owner: DatabaseSync,
): Promise<RunningServer> {
  const log = opts.log ?? (() => {});
  const requestPace = new RequestPace();
  const database = openDatabase(paths.db, opts.migrationsDir);
  const store = new EventStore(database.db);
  const settings = new SettingsStore(paths.settings);
  if (settings.reset) reportFileReset(settings.reset, FILE_RESET_NOTICES.settings, { store, log });
  // Create a configured workspaces folder when it is a real folder (#172); a
  // linked one is refused at allocation and by doctor, not created through.
  try {
    ensureWorktreesRoot(
      resolveWorktrees(paths.home, settings.get().worktrees.directory).dir,
      paths.home,
    );
  } catch (error) {
    log(`workspaces folder: ${error instanceof Error ? error.message : String(error)}`);
  }
  const startedAt = Date.now();
  let port = opts.port;
  let runner: RunnerClient | undefined;
  let closing: Promise<void> | undefined;
  const secrets =
    opts.secrets === "memory"
      ? new MemorySecretStore()
      : (opts.secrets ?? (await createSecretStore(log)));

  // Runners call back into the terminal and browser bridges and session recovery, which exist
  // once the services and routes below are made; nothing connects before `add` at the end.
  const runners = new RunnerHub({
    db: database.db,
    store,
    mcpUpstreamUrl: () => `http://127.0.0.1:${port}/mcp`,
    // Sandboxed runners reach the same MCP handler over their link (`/mcp` stays loopback).
    mcpLink: (request, mcpOpts) => mcp(request, mcpOpts),
    // Idle suspension's memory reserve (#99), read afresh at each runner handshake.
    idleSuspendMemoryReserveMiB: () => settings.get().sessions.providerIdleSuspendMemoryReserveMiB,
    // The user's ACP agents, read afresh at each handshake and pushed again when they change.
    acpAgents: () => settings.get().providers.acpAgents,
    turnedOff: () => settings.get().providers,
    worktreeRoots: () => resolveWorktrees(paths.home, settings.get().worktrees.directory).roots,
    installCache: () => settings.get().worktrees.installCache,
    // The user's routers, read afresh at each handshake and after each change (their keys
    // come from the keychain into the runner's memory, never a file).
    routers: () => routerRuntime(settings.get().providers.routers, secrets),
    onStatus: () => hub.broadcastRunner(runners.status()),
    onStream: (stream) => {
      if (stream.kind === "pty.output") terminals.onStream(stream);
      else browserBridge.onStream(stream);
    },
    onReady: (runnerId) => {
      services.checksLoop.onRunnerReady();
      // Reconcile background tracking with the (re)connected runner: adopt, or close out (#86 review).
      void services.backgrounds.onRunnerReady();
      // Starts queued sessions that waited for a draining or missing runner (#27).
      services.lifecycle.drainQueue();
      void services.recovery.onRunnerReady(runnerId);
    },
    requestTimeoutFloorMs: opts.runnerRequestTimeoutFloorMs,
    log,
  });
  const runnerStatus = () => runners.status();
  const hub = new WsHub(store, database.db, runnerStatus, {
    flushMs: opts.realtimeFlushMs,
    updateStatus: () => services.updates.snapshot(),
    artifacts: { artifactForPath: (path) => services.artifacts.artifactForPath(path) },
  });
  const builtin = opts.builtinProviders ?? process.env.CODEDEN_BUILTIN_PROVIDERS !== "0";
  const exec = opts.exec ?? runTool;
  const sandboxes = new SandboxService({
    store,
    providers: () => runners.home().providers(),
    db: database.db,
    hub: runners,
    settings: () => settings.get().worktrees,
    home: paths.home,
    box: opts.executionBackends?.box ?? new UpstashBackend(paths.home),
    docker:
      opts.executionBackends?.docker ??
      new DockerBackend({ home: paths.home, exec, gitIdentity: () => gitIdentity(exec), log }),
    ssh: opts.executionBackends?.ssh ?? new SshBackend({ exec, log }),
    fake: opts.enableFakeProvider === true,
    connectTimeoutMs: opts.sandboxConnectTimeoutMs,
    log,
  });
  // Starting a big home is a lot of synchronous work: yield between the stages so timers,
  // health checks and whatever else was already scheduled still run (#640).
  await yieldToEventLoop();
  const services = createServices({
    db: database.db,
    store,
    settings,
    paths,
    runner: runners.home(),
    runners,
    sandboxes,
    secrets,
    exec: opts.exec,
    locate: opts.locate,
    refreshPath: opts.refreshPath,
    utility: opts.utility,
    presence: hub,
    userHome: opts.userHome,
    projectsDir: opts.projectsDir,
    askUserWaitMs: opts.askUserWaitMs,
    imageEngines: opts.imageEngines ?? (builtin ? undefined : new ImageEngineRegistry([])),
    voice: opts.voice,
    localStt: opts.localStt,
    localTts: opts.localTts,
    orchestration: opts.orchestration,
    github: opts.github,
    automations: opts.automations,
    factory: opts.factory,
    selfUpdate: opts.selfUpdate,
    updates: opts.updates,
    worktreeCleanup: opts.worktreeCleanup,
    requestPace,
    sessionArchive: opts.sessionArchive,
    autoRetry: opts.autoRetry,
    turnLimit: opts.turnLimit,
    machinePressure: opts.machinePressure,
    autoCompact: opts.autoCompact,
    gitBroker: opts.gitBroker,
    parallelStarts: opts.parallelStarts,
    delegate: opts.delegate,
    chatBridge: opts.chatBridge,
    routers: {
      onChanged: () => {
        // Every runner applies the routers to the servers it starts from now on, and the home
        // runner lists OpenCode's models again so the picker follows at once.
        void runners.configureRouters();
        const home = runners.home();
        if (home.isConnected()) {
          void home
            .request({ name: "provider.detect", providerId: "opencode" })
            .catch((error: unknown) =>
              log(`routers: listing OpenCode models failed: ${String(error)}`),
            );
        }
      },
    },
    log,
  });
  await yieldToEventLoop();
  // Find out early whether `generate_image` can be offered to agents.
  void services.images.refresh();
  services.lifecycle.start();
  services.machinePressure.start();
  services.turnLimit.start();
  services.orchestration.start();
  services.github.start({ sync: opts.github?.sync ?? process.env.CODEDEN_GITHUB_SYNC !== "0" });
  services.bitbucket.start({ sync: opts.github?.sync ?? process.env.CODEDEN_GITHUB_SYNC !== "0" });
  services.azure.start({ sync: opts.github?.sync ?? process.env.CODEDEN_GITHUB_SYNC !== "0" });
  // A folder may have gained a git checkout or a GitHub remote while CodeDen was away.
  services.redetector.start();
  services.usage.start();
  services.automations.start();
  services.factory.start();
  services.previews.start();
  services.tutorial.start();
  services.worktreeCleanup.start();
  services.sessionArchive.start();
  services.unwatchedApprovals.start();
  // Also shows the images of tool calls stored while the server stopped mid-copy.
  void services.generatedImages.start();
  // Likewise links the full outputs of MCP calls truncated while the server was away (#92).
  void services.mcpOutputs.start();
  services.prFeedback.start();
  services.prWatch.start();
  services.autoRetry.start();
  services.startRetry.start();
  services.recovery.start();
  services.limited.start();
  services.checksLoop.start();
  services.circlesGuard.start();
  services.heldPathGuard.start();
  services.hooksLoop.start();
  services.goalLoop.start();
  // After the checks loop: its deferred turn handling registers a check run first, so an
  // auto-compaction judged right after a turn defers to it instead of racing it.
  services.autoCompact.start();
  services.backgrounds.start();
  services.notes.start();
  services.delegate.start();
  // Settles failed runs whose work moved on, including those left from before a restart.
  services.inboxSettler.start();
  // Posts what waits on a person to the owner's chat bridge, when one is on (#272).
  services.chatBridge.start();
  const stopUpdateEvents = services.updates.onChange((status) => hub.broadcastUpdate(status));
  // Every window hears when an agent starts using a session's browser, to show the panel.
  const stopBrowserEvents = services.browser.agentActivity.onChange((sessionId, acting) =>
    hub.broadcastBrowser(sessionId, acting),
  );
  services.updates.start();
  await yieldToEventLoop();

  let baseOrigins = new Set<string>();
  const app = new Hono();
  // Background upkeep (search backfill, cold archiving) waits for a quiet gap between batches so
  // health checks and other requests are answered first (#640).
  app.use(async (_c, next) => {
    const end = services.requestPace.begin();
    try {
      await next();
    } finally {
      end();
    }
  });
  const wss = new WebSocketServer({ noServer: true });
  // The HTTP server never listens itself: `HttpListener` hands it connections, so network
  // access can move between 127.0.0.1 and 0.0.0.0 without touching open connections.
  const httpServer = createAdaptorServer({ fetch: app.fetch, websocket: { server: wss } });
  const listener = new HttpListener(httpServer as import("node:http").Server);
  const network = new NetworkAccess({
    store: new RemoteAccessStore(paths.remoteAccess, Date.now, (reset) =>
      reportFileReset(reset, FILE_RESET_NOTICES.remoteAccess, { store, log }),
    ),
    listener,
    interfaces: opts.networkInterfaces,
    securityLogFile: paths.remoteAccessLog,
    log,
  });
  // Scoped tokens for external agents (#176): hashes only, managed from this computer.
  const remoteAgents = new RemoteAgentStore(paths.remoteAgents, Date.now, (reset) =>
    reportFileReset(reset, FILE_RESET_NOTICES.remoteAgents, { store, log }),
  );
  if (remoteAgents.enabled && remoteAgents.allowRemote) {
    log(
      "remote agent tokens are allowed from other devices: use https through your own tunnel or VPN; CodeDen does not terminate TLS",
    );
  }
  const sessionCookie = () => `codeden_session_${port}`;
  const tokenCookie = () => `codeden_token_${port}`;
  const allowedOrigins = () => {
    const own = [...network.ownHosts()].map((h) => `http://${h}:${port}`);
    return own.length === 0 ? baseOrigins : new Set([...baseOrigins, ...own]);
  };
  // First, so the "locked" and "forbidden" answers carry the policy too.
  app.use("*", contentSecurityPolicy());
  app.use(
    "*",
    securityMiddleware({
      token: opts.token,
      cookieName: tokenCookie,
      allowedOrigins,
      // `/mcp` authenticates agents with per-session tokens instead of the install token.
      publicPaths: new Set(["/api/health", "/mcp"]),
      // The remote agent endpoint authenticates with its own scoped tokens (#176).
      selfAuthenticatedPaths: new Set(["/remote/mcp"]),
      // Agents and the desktop app only: never reachable from another device.
      loopbackOnlyPaths: new Set(["/mcp", "/api/remote-agents", ...BROWSER_LOOPBACK_ONLY_PATHS]),
      remote: {
        enabled: () => network.enabled,
        ownHosts: () => network.ownHosts(),
        trustedOrigins: () => network.store.trustedOrigins,
        port: () => port,
        sessionCookieName: sessionCookie,
        verifySession: (token) => network.store.verifySession(token),
      },
    }),
  );
  const api = createApi({
    services,
    runnerStatus,
    startedAt,
    network: { network, sessionCookie, tokenCookie, token: opts.token },
    remoteAgents,
    log,
    shutdown: ({ stopRunner }) => {
      opts.onShutdownStart?.();
      setTimeout(() => {
        void close({ stopRunner })
          .catch((error: unknown) => {
            log(`server shutdown failed: ${String(error)}`);
            return 1;
          })
          .then((exitCode) => opts.onShutdownRequest?.(exitCode ?? 0));
      }, 50);
    },
  });
  app.route("/api", api);
  const mcp = createMcpHandler({ tokens: services.mcpTokens, registry: services.tools, log });
  app.all("/mcp", (c) => mcp(c.req.raw));
  const remoteMcp = createRemoteMcpHandler({ store: remoteAgents, services, log });
  app.all("/remote/mcp", (c) => remoteMcp(c.req.raw, { remote: isRemoteRequest(c) }));
  app.get(
    "/ws",
    upgradeWebSocket(() => hub.handlers()),
  );
  const terminals = new TerminalBridge({
    runner: services.runner,
    runners,
    cwdFor: (sessionId) => {
      const session = sessionId ? services.sessionRepo.find(sessionId)?.session : undefined;
      return session ? sessionWorkdir(session) : paths.home;
    },
    log,
  });
  const stopTerminalEvents = store.subscribe((events) => terminals.onEvents(events));
  app.get("/ws/pty", async (c, next) => {
    const query = TerminalQuery.safeParse(c.req.query());
    if (!query.success)
      return c.json({ error: { code: "bad_request", message: "Invalid terminal query" } }, 400);
    return upgradeWebSocket(() => terminals.handlers(query.data))(c, next);
  });
  const browserBridge = mountBrowserSockets(app, services, log);
  mountWeb(app, findWebDir(opts.webDir));

  if (network.store.enabled && !network.store.passwordSet) {
    log("network access is on but no password is set: listening on 127.0.0.1 only");
  }
  port = await listener.listen(opts.port, network.desiredHost());
  baseOrigins = new Set([...loopbackOrigins(port), ...(opts.allowedOrigins ?? [])]);
  const url = `http://127.0.0.1:${port}`;
  const lock: ServerLock = {
    pid: process.pid,
    port,
    version: CODEDEN_VERSION,
    startedAt: new Date(startedAt).toISOString(),
  };
  writeJsonFile(paths.serverLock, lock);
  log(`server listening on ${url}`);
  // Index transcript items the search index hasn't seen yet, a batch at a time (§6).
  const searchBackfill = new SearchBackfill(database.db, { log, pace: services.requestPace });
  searchBackfill.start();
  if (network.enabled) {
    log(
      `network access on: ${network
        .addresses()
        .map((a) => `${a.label} ${a.url}`)
        .join(", ")}`,
    );
  }

  if (opts.checkSetupOnStart !== false) {
    // Re-check tools silently on every launch (§14 step 6); results are cached.
    services.setup
      .status({ refresh: true })
      .catch((error: unknown) => log(`setup: ${String(error)}`));
  }

  if (opts.runner !== false) {
    const args = [
      ...(opts.enableFakeProvider ? ["--fake"] : []),
      ...(opts.enableFakeAltProvider ? ["--fake-alt"] : []),
      ...(builtin ? [] : ["--no-builtin"]),
      ...(opts.openCodeExecutable ? ["--opencode", opts.openCodeExecutable] : []),
    ];
    const launch = opts.runner ?? defaultRunnerLaunch(args) ?? null;
    const launchProblem = launch ? undefined : runnerLaunchProblem();
    if (launchProblem) log(`runner: ${launchProblem}`);
    runner = runners.add({
      id: HOME_RUNNER_ID,
      backend: "local",
      home: true,
      dir: paths.home,
      lockFile: paths.runnerLock,
      launch,
      launchProblem,
      startTimeouts: opts.runnerStartTimeouts,
    });
    const started = runner.start();
    if (opts.waitForRunner) await started;
    else started.catch((error: unknown) => log(`runner: ${String(error)}`));
  }

  // Sessions in containers from before this start continue there, through new links.
  void sandboxes.reattach();

  async function close(closeOpts: { stopRunner?: boolean } = {}): Promise<void> {
    closing ??= (async () => {
      services.lifecycle.stop();
      services.buildLanes.stop();
      services.machinePressure.stop();
      services.turnLimit.stop();
      services.orchestration.stop();
      services.github.stop();
      services.bitbucket.stop();
      // Its git checks run in project folders: waited for below, before the database closes.
      const redetectorStopped = services.redetector.stop();
      services.usage.stop();
      services.automations.stop();
      // Before the previews, which it may be starting, and the database, which it reads.
      const tutorialStopped = services.tutorial.stop();
      services.factory.stop();
      await tutorialStopped;
      await services.previews.close();
      services.worktreeCleanup.stop();
      services.unwatchedApprovals.stop();
      services.generatedImages.stop();
      services.mcpOutputs.stop();
      services.prFeedback.stop();
      services.prWatch.stop();
      services.autoRetry.stop();
      services.startRetry.stop();
      services.recovery.stop();
      services.limited.stop();
      services.checksLoop.stop();
      services.circlesGuard.stop();
      services.heldPathGuard.stop();
      services.hooksLoop.stop();
      services.goalLoop.stop();
      services.autoCompact.stop();
      services.backgrounds.stop();
      services.notes.stop();
      services.delegate.stop();
      services.inboxSettler.stop();
      services.chatBridge.stop();
      services.updates.stop();
      await searchBackfill.stop();
      await services.sessionArchive.stop();
      await services.localStt.stop();
      await services.localTts.stop();
      await redetectorStopped;
      stopUpdateEvents();
      stopBrowserEvents();
      stopTerminalEvents();
      sandboxes.accounts.close();
      await runners.close({ stopHome: closeOpts.stopRunner });
      hub.close();
      wss.close();
      await listener.close();
      if ("closeAllConnections" in httpServer) httpServer.closeAllConnections();
      database.close();
      rmSync(paths.serverLock, { force: true });
      owner.close();
    })();
    return closing;
  }

  return {
    port,
    url,
    launchUrl: `${url}/?token=${opts.token}`,
    paths,
    store,
    database,
    services,
    runner,
    runners,
    network,
    close,
  };
}

/** Type of the HTTP API for the Hono RPC client (`hc<AppType>(baseUrl + "/api")`). */
export type AppType = ReturnType<typeof createApi>;

/** The user's git name and email on this machine, for commits made in sandboxes. */
async function gitIdentity(exec: Exec): Promise<{ name: string | null; email: string | null }> {
  const read = async (key: string) => {
    const result = await exec("git", ["config", "--get", key], { timeoutMs: 5_000 });
    return result.code === 0 ? result.stdout.trim() || null : null;
  };
  return { name: await read("user.name"), email: await read("user.email") };
}
