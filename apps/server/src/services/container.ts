import { homedir } from "node:os";
import { join } from "node:path";
import {
  acpSecretKey,
  FREEBUFF_PROVIDER_ID,
  isFactoryMode,
  listedModel,
  messageFrom,
  type Project,
  type Session,
} from "@codeden/contracts";
import {
  AUTOMATIC_SEND_ENV,
  createImageEngineRegistry,
  type ImageEngineRegistry,
} from "@codeden/providers";
import type { Db } from "../db/client";
import type { EventStore } from "../events/store";
import { noSandboxes, type SandboxService } from "../execution/sandboxes";
import { ToolRegistry } from "../mcp/registry";
import { McpTokenStore } from "../mcp/tokens";
import { allTools } from "../mcp/tools";
import { approvalItem, questionItem } from "../mcp/tools/shared/session-items";
import type { HomePaths } from "../paths";
import { resolveWorktrees } from "../paths";
import { remoteApprovalRefusal } from "../remote/tools";
import type { SettingsStore } from "../settings-store";
import { AgentConfigService } from "./agent-config/agent-config-service";
import { reportedCommands } from "./agent-config/slash-commands";
import { AppTestService } from "./app-test/app-test-service";
import { ArtifactService } from "./artifacts";
import { AutomationService, type AutomationServiceDeps } from "./automations/automation-service";
import { BitbucketService } from "./bitbucket/service";
import { BrowserService } from "./browser/browser-service";
import { type ChatBridgeOptions, ChatBridgeService } from "./chat-bridge/chat-bridge-service";
import { DecisionsService } from "./decisions";
import { DelegateService, type DelegateServiceDeps } from "./delegate/delegate-service";
import { DenService } from "./den/den-service";
import { DenSwitches } from "./den/switches";
import { DiagnosticsService } from "./diagnostics/diagnostics-service";
import { errorMessage, ServiceError } from "./errors";
import { type Exec, runTool } from "./exec";
import { type FactoryOptions, FactoryService } from "./factory/factory-service";
import { type FactoryGithub, GithubFactoryPort } from "./factory/github-port";
import { budgetExceeded } from "./factory/policy";
import { RoutedFactoryPort } from "./factory/routed-port";
import { runnerAudit, runnerCheck } from "./factory/runner-audit";
import { FactorySetupService } from "./factory/setup-guide";
import { StartedRepositories } from "./factory/setup-record";
import { isFactorySession } from "./factory/starter";
import { TutorialStore } from "./factory/tutorial/store";
import { TutorialService } from "./factory/tutorial/tutorial-service";
import { FILE_RESET_NOTICES, reportFileReset } from "./file-reset-notice";
import { ConfigFiles } from "./files/config-files";
import { AzureDevOpsService, type AzureDevOpsServiceDeps } from "./forges/azure/service";
import { createGitBroker, type GitBroker } from "./git-broker";
import { GiteaForges } from "./gitea/forges";
import { GithubService, type GithubServiceDeps } from "./github/github-service";
import { projectTrustedAuthors } from "./github/review-trust";
import { GitLabService } from "./gitlab/gitlab-service";
import { Glab } from "./gitlab/glab";
import { GpuProbeService } from "./gpu";
import { ImageService } from "./images/image-service";
import { InboxService } from "./inbox-service";
import { RunFailedSettler } from "./inbox-settle";
import { LocalFactoryPort } from "./local-work/factory-port";
import { LocalMove } from "./local-work/move";
import { LocalWork } from "./local-work/service";
import { commitVisionWith } from "./local-work/vision";
import { RequestPace } from "./maintenance/request-pace";
import { SessionArchive, type SessionArchiveOptions } from "./maintenance/session-archive";
import { MemoryService, runnerMemoryOneShot } from "./memory/memory-service";
import { ModelProviderService } from "./model-providers/model-provider-service";
import { GithubServicePort } from "./orchestration/github-port";
import { IncomeGoalService } from "./orchestration/income-goal";
import { ModelHealth } from "./orchestration/model-health";
import { ModelHealthStore } from "./orchestration/model-health-store";
import {
  type OrchestrationOptions,
  OrchestrationService,
} from "./orchestration/orchestration-service";
import type { AutomationPort, GithubPort } from "./orchestration/ports";
import { PathClaims } from "./path-claims";
import { Checkout } from "./preview/checkout";
import { FactoryPreviews } from "./preview/preview";
import { readProjectConfig } from "./projects/project-config";
import { ProjectService } from "./projects/project-service";
import { ProjectRedetector } from "./projects/redetector";
import { ProviderHistoryService } from "./providers/history";
import { findModel } from "./providers/model-choice";
import { RouterService } from "./routers/router-service";
import {
  isRemoteRunner,
  type RunnerPort,
  type RunnerRouter,
  redetectProviders,
  singleRunner,
} from "./runner-port";
import type { SecretStore } from "./secrets";
import { AutoCompact, type AutoCompactDeps } from "./sessions/auto-compact";
import { AutoRetry, type AutoRetryDeps } from "./sessions/auto-retry";
import { BackgroundCommands, defaultBackgroundGlobalLimit } from "./sessions/background-commands";
import { buildCacheEnv } from "./sessions/build-cache";
import { BuildLanes, DEFAULT_BUILD_LIMIT, resolveBuildLanes } from "./sessions/build-lanes";
import { ChecksLoop } from "./sessions/checks-loop";
import { CirclesGuard } from "./sessions/circles-guard";
import { crowdedMeter } from "./sessions/crowded";
import { GeneratedImages } from "./sessions/generated-images";
import { GoalLoop } from "./sessions/goal-loop";
import { HeldPathGuard } from "./sessions/held-path-guard";
import { HooksLoop } from "./sessions/hooks-loop";
import { issueTextFromDb } from "./sessions/issue-text";
import { SessionLauncher } from "./sessions/launcher";
import { SessionLifecycle, type SessionPresence } from "./sessions/lifecycle";
import { createResumeGate, SessionLimited } from "./sessions/limited";
import { SessionLoops } from "./sessions/loop";
import { type MachinePressureDeps, MachinePressureMonitor } from "./sessions/machine-pressure";
import { McpOutputs } from "./sessions/mcp-outputs";
import { Outbox } from "./sessions/outbox";
import { PrFeedbackService } from "./sessions/pr-feedback";
import { PrWatchService } from "./sessions/pr-watch";
import { QuestionBroker } from "./sessions/questions";
import { QueueService } from "./sessions/queue";
import { SessionRecovery } from "./sessions/recovery";
import { SessionRepo } from "./sessions/repo";
import { SessionNotes } from "./sessions/session-notes";
import { SessionService } from "./sessions/session-service";
import { StartRetry } from "./sessions/start-retry";
import { StartSlots } from "./sessions/start-slots";
import { StorageMeter } from "./sessions/storage-meter";
import { SharedTurnLimit, type SharedTurnLimitDeps } from "./sessions/turn-limit";
import { UnwatchedApprovals, type UnwatchedApprovalsDeps } from "./sessions/unwatched-approvals";
import { WorktreeCleanup, type WorktreeCleanupDeps } from "./sessions/worktree-cleanup";
import { ClaudeSdkService } from "./setup/claude-sdk";
import { SetupService } from "./setup/setup-service";
import { execLocate, type Locate } from "./setup/tool-lookup";
import { SystemUsageSampler } from "./system-usage";
import { TechDebtService } from "./tech-debt/tech-debt-service";
import { AndroidToolchain } from "./toolchains/android";
import { GameToolchain } from "./toolchains/game";
import { IosToolchain } from "./toolchains/ios";
import { LinuxToolchain } from "./toolchains/linux";
import { MinecraftToolchain } from "./toolchains/minecraft";
import { WebToolchain } from "./toolchains/web";
import { CliUpdateService } from "./updates/cli-updates";
import { DesktopUpdateService } from "./updates/desktop";
import { notesSources, updateRegistry } from "./updates/registry";
import { type SelfUpdateHost, UpdateService, type Updates } from "./updates/service";
import { UploadStore } from "./uploads";
import { billingFromSetup } from "./usage/billing";
import { codeDenLink, LocalUsage } from "./usage/local-usage";
import { UsageService } from "./usage/usage-service";
import { ProviderUtilityService, runnerOneShot, type UtilityService } from "./utility";
import { DictationHints } from "./voice/hints/dictation-hints";
import { LocalSttService, type LocalSttServiceDeps } from "./voice/local/local-stt-service";
import { LocalTtsService, type LocalTtsServiceDeps } from "./voice/local-tts/local-tts-service";
import { VoiceService } from "./voice/voice-service";
import { WorkbenchService } from "./workbench/workbench-service";
import { remoteWorkspaceFs, type WorkspaceFs, workspaceFsFor } from "./workspace-fs/workspace-fs";

export interface ServicesOptions {
  db: Db;
  store: EventStore;
  settings: SettingsStore;
  paths: HomePaths;
  /** The home runner: provider detection, utility jobs, orchestrator and PMs. */
  runner: RunnerPort;
  /** Routes each session to its own runner (`docs/remote-runners.md` §8); default: `runner`. */
  runners?: RunnerRouter;
  /** Clone URLs and brokered git credentials for sandbox runners (§9); tests inject one. */
  gitBroker?: GitBroker;
  /**
   * Containers for projects whose sessions run in them (`docs/remote-runners.md` §8); made by
   * the server next to its runner hub. Without it every project runs locally.
   */
  sandboxes?: SandboxService;
  secrets: SecretStore;
  exec?: Exec;
  /** Finds claude, codex, gh and glab for the setup checks (tests fake it with `exec`). */
  locate?: Locate;
  /** Picks up PATH changes before a setup re-check (tests that pin PATH pass a no-op). */
  refreshPath?: () => Promise<unknown>;
  utility?: UtilityService;
  /** Which sessions a connected UI is watching; without it, every session counts as watched. */
  presence?: SessionPresence;
  /** Default clone location (`~/codeden-projects`). */
  projectsDir?: string;
  /** User home for provider config roots (`~/.claude`, `~/.codex`). */
  userHome?: string;
  /** How long `ask_user` waits before returning "pending" (default 4 minutes). */
  askUserWaitMs?: number;
  /** Image engines (§12.5); Codex, Gemini and OpenAI with keychain API keys by default. */
  imageEngines?: ImageEngineRegistry;
  /** Cloud voice API base URLs (tests point them at a local stub). */
  voice?: { elevenLabsBaseUrl?: string; openAiBaseUrl?: string };
  /** Local Whisper downloads and runtime (tests serve fixtures and inject a fake runtime). */
  localStt?: Pick<
    LocalSttServiceDeps,
    "fetch" | "platform" | "runtimePins" | "models" | "loadRuntime" | "idleUnloadMs"
  >;
  /** Local Kokoro downloads and runtime (tests serve fixtures and inject a fake runtime). */
  localTts?: Pick<
    LocalTtsServiceDeps,
    "fetch" | "platform" | "runtimePins" | "models" | "sharedFiles" | "loadKokoro" | "idleUnloadMs"
  >;
  /** Orchestration seams and timings (§8): GitHub and automation ports, wake debounce. */
  orchestration?: OrchestrationOptions & { github?: GithubPort; automation?: AutomationPort };
  /** GitHub API transport and poll intervals (tests point them at a fake GitHub). */
  github?: Pick<GithubServiceDeps, "fetch" | "baseUrl" | "idleIntervalMs" | "activeIntervalMs">;
  /** Azure DevOps read path transport and API version (tests point them at a fake Azure). */
  azure?: Pick<AzureDevOpsServiceDeps, "fetch" | "apiVersion">;
  /** Automation clock, scheduler timings and file rescans (tests). */
  automations?: Pick<
    AutomationServiceDeps,
    "now" | "scheduler" | "templatesDir" | "rescanMs" | "fetch"
  >;
  /** Factory loop timings and its GitHub port (§10.1; tests pass a scripted GitHub). */
  factory?: FactoryOptions & { github?: FactoryGithub };
  /** How the hosting process was started and how it restarts into another version (§16). */
  selfUpdate?: SelfUpdateHost;
  /** Update check transport (tests). */
  updates?: { fetch?: typeof fetch; intervalMs?: number };
  /** Worktree cleanup clock and sweep timings (tests). */
  worktreeCleanup?: Pick<WorktreeCleanupDeps, "now" | "intervalMs" | "initialDelayMs">;
  /** Tracks HTTP requests so background upkeep waits for a quiet gap (#640). */
  requestPace?: RequestPace;
  /** Cold archive retention and pass timings (tests). */
  sessionArchive?: Pick<
    SessionArchiveOptions,
    "retentionMs" | "batchSize" | "intervalMs" | "initialDelayMs" | "now"
  >;
  /** Unwatched approvals: how long they wait for the user (tests shorten it). */
  unwatchedApprovals?: Pick<UnwatchedApprovalsDeps, "waitMs" | "now">;
  /** Shorter retry waits (tests). */
  autoRetry?: Pick<AutoRetryDeps, "delaysMs" | "usageMarginMs">;
  /** Shorter auto-compact waits and clock (tests). */
  autoCompact?: Pick<AutoCompactDeps, "idleMs" | "recheckMs" | "now">;
  /** How many sessions may open at once per runner (#5); the machine's size by default. */
  parallelStarts?: number;
  /** Shared turn limit seams (tests): the machine reading and how often it is retried. */
  turnLimit?: Pick<SharedTurnLimitDeps, "machine" | "retryMs">;
  /** Machine pressure seams (tests): the reading and sampling timings; the host sampler otherwise. */
  machinePressure?: Pick<
    MachinePressureDeps,
    "probe" | "intervalMs" | "recoveryMs" | "probeTimeoutMs" | "now"
  >;
  /** Cross-provider delegation from a session (#88): cap and stall thresholds (defaults in contracts). */
  delegate?: Pick<
    DelegateServiceDeps,
    "cap" | "stallWarnMs" | "stallCriticalMs" | "sweepMs" | "groupWindowMs"
  >;
  /** Routers (Settings → Providers → Routers): HTTP for discovery and the runner notice. */
  routers?: { fetch?: typeof fetch; onChanged?: () => void };
  /** Chat bridge (#272): HTTP for deliveries, timings and clock for tests. */
  chatBridge?: Pick<ChatBridgeOptions, "fetch" | "intervalMs" | "now">;
  log?: (message: string) => void;
}

/** Every application service, wired together. Routes and the realtime hub use these. */
export interface AppServices {
  decisions: DecisionsService;
  db: Db;
  store: EventStore;
  settings: SettingsStore;
  paths: HomePaths;
  /** The home runner (global work). Session work goes through `runners.forSession`. */
  runner: RunnerPort;
  /** Which runner serves each session. */
  runners: RunnerRouter;
  /** Execution backends and the sandboxes of projects whose sessions run in containers. */
  sandboxes: SandboxService;
  secrets: SecretStore;
  utility: UtilityService;
  projects: ProjectService;
  /** Bounded JDK/Gradle/plugin.yml/server-dir/Docker probes for Minecraft toolchain projects. */
  minecraftToolchain: MinecraftToolchain;
  /** Bounded distro/build/packaging/runtime probes for Linux toolchain projects. */
  linuxToolchain: LinuxToolchain;
  /** Bounded manifest/lockfile/framework/stage probes for web toolchain projects. */
  webToolchain: WebToolchain;
  /** Bounded Xcode/Swift/xtool/WSL probes for this host's iOS/macOS toolchain. */
  iosToolchain: IosToolchain;
  /** Bounded JDK/Android CLI/SDK/adb/emulator/Gradle probes for Android toolchain projects. */
  androidToolchain: AndroidToolchain;
  /** Bounded engine/DCC/middleware probes for game projects, on the runner's machine. */
  gameToolchain: GameToolchain;
  /** Re-detects projects' git checkout and GitHub remote (§9): on demand, on start, after turns. */
  redetector: ProjectRedetector;
  sessionRepo: SessionRepo;
  sessions: SessionService;
  /** The shared turn limit across every project and runner (#3). */
  turnLimit: SharedTurnLimit;
  /** One sampler for the System panel and admission pressure for turns and heavy builds. */
  systemUsage: SystemUsageSampler;
  /** Cached machine pressure shared by turn and build admission. */
  machinePressure: MachinePressureMonitor;
  /** Bounded graphics-adapter probes for Settings → Hardware and `codeden doctor`. */
  gpu: GpuProbeService;
  /** Read-only counts and tool latency for `/api/diagnostics`. */
  diagnostics: DiagnosticsService;
  /** The queued-message tray: list, edit, delete and send-now. */
  queue: QueueService;
  lifecycle: SessionLifecycle;
  recovery: SessionRecovery;
  questions: QuestionBroker;
  mcpTokens: McpTokenStore;
  /** CodeDen's tool registry (§8.3), exposed over MCP and to API handlers. */
  tools: ToolRegistry;
  workbench: WorkbenchService;
  inbox: InboxService;
  /** Posts inbox items that wait on a person to the owner's chat webhook or bot (#272). */
  chatBridge: ChatBridgeService;
  /** Staged/durable project memory and its pre-compaction flush (#84). */
  memory: MemoryService;
  /** Settles failed runs whose work moved on (§11.1), at startup and as work changes. */
  inboxSettler: RunFailedSettler;
  artifacts: ArtifactService;
  /** Attachments uploaded in the app before the message that sends them. */
  uploads: UploadStore;
  /** Session browsers in the runner (§12.2), for the panel and the agent tools. */
  browser: BrowserService;
  /** Recorded app tests (#96): run, persist and list them. */
  appTest: AppTestService;
  /** `generate_image` engines, caps and the settings test (§12.5). */
  images: ImageService;
  /** Optional cloud text to speech and transcription (§11.3). */
  voice: VoiceService;
  /** Local Whisper: runtime and model downloads, and transcription (§11.3). */
  localStt: LocalSttService;
  /** Local Kokoro: runtime and model downloads, and speech synthesis on the CPU (§11.3). */
  localTts: LocalTtsService;
  /** Update checks and one-click self-update (§16; the desktop app's own updater, §17). */
  updates: Updates;
  cliUpdates: CliUpdateService;
  setup: SetupService;
  /** Claude Code support: the Claude Agent SDK, installed on demand (§14). */
  claudeSdk: ClaudeSdkService;
  configFiles: ConfigFiles;
  /** Provider memory, skills, subagents and MCP servers (§12.4). */
  agentConfig: AgentConfigService;
  /** Orchestrator and PM sessions, digests, notices, conflicts (§8). */
  orchestration: OrchestrationService;
  /** The Control page income goal (#37): the owner's target and pasted figure. Owner-only. */
  incomeGoal: IncomeGoalService;
  /** GitHub connection, issue/PR sync, PRs and evidence (§9). */
  github: GithubService;
  /** Per-project tech debt: aggregated GitHub signals and the imported finding ledger (#201). */
  techDebt: TechDebtService;
  /** Azure DevOps, read-only: remote detection, repositories, PRs + builds, work items. */
  azure: AzureDevOpsService;
  /** Bitbucket Cloud connection and read-only issue/PR/checks sync (§9). */
  bitbucket: BitbucketService;
  /** GitLab through glab (read-only first slice): connection, detection and on-demand sync. */
  gitlab: GitLabService;
  /** Every factory project's work today, for the Den (§13). */
  den: DenService;
  denSwitches: DenSwitches;
  /** Usage and cost reports, budgets and rate limits (§12.6). */
  usage: UsageService;
  /** Automations: definitions, scheduler, runs and issue triage (§10). */
  automations: AutomationService;
  /** Autonomy modes and the dark-factory loop (§10.1). */
  factory: FactoryService;
  /** Setting a project up as a factory: vision, first commit, GitHub repository, mode (§10.1). */
  factorySetup: FactorySetupService;
  /** The factory tutorial in the Den (§13). */
  tutorial: TutorialService;
  previews: FactoryPreviews;
  /** Session archive and worktree cleanup (§9). */
  worktreeCleanup: WorktreeCleanup;
  /** Request-idle tracker for background upkeep (#640). */
  requestPace: RequestPace;
  /** Cold archive/restore of old archived sessions' transcripts (#640). */
  sessionArchive: SessionArchive;
  /** Denies approvals nobody is there to answer, so unattended work never waits forever. */
  unwatchedApprovals: UnwatchedApprovals;
  /** Images made with a provider's own tools: stored as artifacts and shown inline. */
  generatedImages: GeneratedImages;
  /** Full outputs of truncated MCP calls (#92): stored as artifacts and shown inline. */
  mcpOutputs: McpOutputs;
  /** CI failures, requested changes and conflicts sent to user-started sessions' agents (§9). */
  prFeedback: PrFeedbackService;
  /** Opt-in per-session PR watch (#93): transition notices that wake the session itself. */
  prWatch: PrWatchService;
  /** Continues agent sessions after transient failures and usage limits. */
  autoRetry: AutoRetry;
  /** Restarts a session start that failed only because the PC was busy. */
  startRetry: StartRetry;
  /** Compacts sessions by themselves at the user's threshold, or after sitting idle. */
  autoCompact: AutoCompact;
  /** The visible Limited state when those retries give up (#89): snooze / resume-at-reset / stop. */
  limited: SessionLimited;
  /** "Keep going until checks pass": runs a session's frozen checks after each turn (§9). */
  checksLoop: ChecksLoop;
  /** The circles guard: stops and redirects an agent turn that repeats failing commands or churns one file. */
  circlesGuard: CirclesGuard;
  /** Held-path guard (#586): one advisory notice when a turn edits a path another live session holds. */
  heldPathGuard: HeldPathGuard;
  /** Heavy-build slots per project and machine-wide (`build-lanes.ts`), shared with the factory. */
  buildLanes: BuildLanes;
  /** Event-driven project hooks after tool calls and turns (§9.1). */
  hooksLoop: HooksLoop;
  /** Verified Goal mode (#85): verifies a session goal against evidence after each turn. */
  goalLoop: GoalLoop;
  /** Repeating prompts (`/loop`). */
  loops: SessionLoops;
  /** Background commands (#86): starts, caps, completion cards and wake messages (§7.1). */
  backgrounds: BackgroundCommands;
  /** Runner notes to a session's agent (#638): a transcript notice and a `codeden` wake. */
  notes: SessionNotes;
  /** Cross-provider `delegate_task` children: grouped results, schema checks, stall signals (#88). */
  delegate: DelegateService;
  /** Hides CodeDen's conversations from providers' own apps (Settings → Providers). */
  providerHistory: ProviderHistoryService;
  /** The user's OpenAI-compatible routers (Settings → Providers → Routers). */
  routers: RouterService;
  /** Known provider templates, the Models.dev catalog, local probes and credential chains. */
  modelProviders: ModelProviderService;
  userHome: string;
  /** A session's files, on the server's disk or its runner's (`docs/remote-runners.md` §10). */
  workspaceFs(session: Session): WorkspaceFs;
}

export function createServices(opts: ServicesOptions): AppServices {
  const exec = opts.exec ?? runTool;
  const userHome = opts.userHome ?? homedir();
  const runners = opts.runners ?? singleRunner(opts.runner);
  const sandboxes = opts.sandboxes ?? noSandboxes(opts.db, opts.runner);
  // One pool of start slots for the whole server (per runner inside): starts hold one, and
  // utility jobs yield to them while the machine is busy (#5).
  const startSlots = new StartSlots(opts.parallelStarts, crowdedMeter());
  const requestPace = opts.requestPace ?? new RequestPace();
  const homeSlots = () => startSlots.busy(opts.runner.runnerId() ?? "home");
  const utility =
    opts.utility ??
    new ProviderUtilityService({
      settings: () => opts.settings.get(),
      oneShot: runnerOneShot(opts.runner),
      busy: homeSlots,
    });
  // Gitea/Forgejo servers come from the Gitea CLI logins and from settings; one instance
  // serves detection, sync and the read endpoints.
  const gitea = new GiteaForges({
    exec,
    secrets: opts.secrets,
    hosts: () => opts.settings.get().gitea.hosts,
    fetch: opts.github?.fetch,
  });
  const projectsDir = opts.projectsDir ?? join(userHome, "codeden-projects");
  const projects = new ProjectService({
    db: opts.db,
    store: opts.store,
    exec,
    projectsDir,
    gitea: (remoteUrl) => gitea.match(remoteUrl),
    hasLocalWork: (projectId) => factory.ctx.move?.isNeeded(projectId) ?? false,
  });
  const sessionRepo = new SessionRepo(opts.db, opts.store);
  const uploads = new UploadStore(opts.paths.uploads);
  const artifacts = new ArtifactService(
    opts.db,
    opts.store,
    opts.paths.artifacts,
    uploads,
    () => opts.settings.get().attachments,
  );
  const outbox = new Outbox(opts.db, opts.store);
  const mcpTokens = new McpTokenStore(opts.db);
  const questions = new QuestionBroker({
    db: opts.db,
    store: opts.store,
    waitMs: opts.askUserWaitMs,
    sendMessage: () => async (sessionId, text, by) => {
      const input = by === "pm" ? messageFrom("pm", text) : { text, attachments: [] };
      await sessions?.send(sessionId, { input, whenBusy: "queue" }, by);
    },
  });
  let sessions: SessionService | undefined;
  let limited: SessionLimited | undefined;
  const decisions = new DecisionsService({ db: opts.db, projects });
  const inbox = new InboxService(
    opts.db,
    opts.store,
    () => (sessionId, requestId, response) => {
      if (!sessions) throw new Error("Session service not ready");
      return sessions.respond(sessionId, { requestId, response });
    },
    () => async (sessionId, text) => {
      if (!sessions) throw new Error("Session service not ready");
      await sessions.send(
        sessionId,
        { input: { text, attachments: [] }, whenBusy: "queue" },
        "user",
      );
    },
  );
  // Chat notices (#272): posts of what waits on a person, from the inbox projection.
  // Telegram approval buttons are resolved through the same inbox rail as the app/remote MCP.
  const chatBridge = new ChatBridgeService({
    file: opts.paths.chatBridge,
    secrets: opts.secrets,
    inbox,
    projects,
    approvalOptions: (item) => {
      if (!item.sessionId || !item.requestId) return undefined;
      return approvalItem(opts.db, item.sessionId, item.requestId)?.options;
    },
    resolveApproval: async ({ inboxItemId, decision, actor }) => {
      const item = inbox.find(inboxItemId);
      if (!item) return { ok: false, error: "That item no longer exists." };
      if (item.status !== "open") return { ok: false, error: `Already ${item.status}.` };
      if (item.kind !== "approval") return { ok: false, error: "Not an approval." };
      if (!item.sessionId || !item.requestId) return { ok: false, error: "No session." };
      const approval = approvalItem(opts.db, item.sessionId, item.requestId);
      const refusal = remoteApprovalRefusal(approval);
      if (refusal) return { ok: false, error: refusal };
      const options = approval?.options ?? ["allow_once", "allow_session", "deny"];
      if (!options.includes(decision))
        return { ok: false, error: "Not allowed for this approval." };
      try {
        await inbox.resolve(item.id, {
          status: "resolved",
          response: { kind: "approval", decision, decidedBy: "remote", actor },
        });
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "Could not resolve." };
      }
      opts.store.append([
        {
          type: "remote_agent.action",
          sessionId: null,
          payload: {
            actor,
            tokenId: "chat-bridge",
            action: decision === "deny" ? "reject" : "approve",
            inboxItemId: item.id,
            targetSessionId: item.sessionId,
            detail: decision,
          },
        },
      ]);
      return { ok: true };
    },
    ...opts.chatBridge,
    onReset: (reset) =>
      reportFileReset(reset, FILE_RESET_NOTICES.chatBridge, { store: opts.store, log: opts.log }),
    log: opts.log,
  });
  // The memory flush (#84): utility one-shots through the home runner (the shared OpenCode
  // server included), its model gated at flush time; settings/providers read fresh per flush.
  const memory = new MemoryService({
    db: opts.db,
    store: opts.store,
    repo: sessionRepo,
    projects,
    settings: () => opts.settings.get(),
    providers: () => opts.runner.providers(),
    oneShot: runnerMemoryOneShot(opts.runner),
    // `usage` is created below; the flush only reads it when a compaction runs, by then it exists.
    rateLimitWindows: () => usage.rateLimitWindows(),
    inbox,
    log: opts.log,
  });
  // Runners that don't share this disk clone the project and get git credentials per operation
  // (§9.2). The token is read when an operation needs it, from the GitHub connection below.
  const gitBroker =
    opts.gitBroker ??
    createGitBroker({ exec, token: async () => (await github.auth.token())?.value ?? null });
  const meter = new StorageMeter(
    opts.paths.home,
    undefined,
    () => resolveWorktrees(opts.paths.home, opts.settings.get().worktrees.directory).roots,
  );
  const workflowSkillsHome = () => (opts.settings.get().workflowSkills.enabled ? userHome : null);
  const agentConfig = new AgentConfigService({
    workflowSkillsHome,
    home: userHome,
    projects,
    repo: sessionRepo,
    backupDir: join(opts.paths.backups, "agent-config"),
    disabledHooksFile: opts.paths.disabledHooks,
    // The proxy the session's own runner gave its agent; MCP tests stay on the home runner.
    mcpProxyUrl: (sessionId) => runners.forSession(sessionId).mcpProxyUrl(),
    runner: opts.runner,
    reportedCommands: (sessionId) => reportedCommands(opts.db, sessionId),
    isRemote: (sessionId) => isRemoteRunner(runners.forSession(sessionId)),
  });
  const pathClaims = new PathClaims(opts.store, issueTextFromDb(opts.db));
  const launcher = new SessionLauncher({
    approvedPaidModels: () => opts.settings.get().providers.approvedPaidModels ?? [],
    workflowSkillsHome,
    decisions,
    allocated: (path) => {
      meter.invalidate(path);
      worktreeCleanup.storage.invalidateReport();
    },
    beforeAllocate: async () => {
      const policy = opts.settings.get().worktrees;
      if (!(await meter.blocked(policy))) return;
      await worktreeCleanup.sweep();
      await meter.refresh();
      const reason = await meter.blocked(policy);
      if (reason)
        throw new ServiceError(
          503,
          "workspace_limit",
          `${reason}. Open Settings → Storage & runners to free space.`,
        );
    },
    repo: sessionRepo,
    projects,
    // Built below with the orchestration service; read only when a session starts.
    groups: () => orchestration.groups,
    runner: opts.runner,
    runners,
    inbox,
    home: opts.paths.home,
    artifacts,
    worktreesDir: () =>
      resolveWorktrees(opts.paths.home, opts.settings.get().worktrees.directory).dir,
    worktreeRoots: () =>
      resolveWorktrees(opts.paths.home, opts.settings.get().worktrees.directory).roots,
    orchestratorDir: opts.paths.orchestrator,
    tokens: mcpTokens,
    git: gitBroker,
    sandboxes,
    tokenSaver: () => opts.settings.get().tokenSaver,
    limit: () => opts.settings.get().limits.maxActiveSessions,
    repositoryAgentConfig: () => opts.settings.get().providers.repositoryAgentConfig,
    projectMemory: (projectId) => memory.memoryNote(projectId),
    idleSuspend: () => {
      const sessions = opts.settings.get().sessions;
      return {
        minutes: sessions.providerIdleSuspendMinutes,
        exemptRoles: sessions.providerIdleSuspendExemptRoles,
      };
    },
    startSlots,
    // A registered ACP agent's credentials: names in settings, values in the keychain.
    acpEnv: async (providerId) => {
      const automatic: Record<string, string> = opts.settings
        .get()
        .providers.automaticSend.includes(providerId)
        ? { [AUTOMATIC_SEND_ENV]: "1" }
        : {};
      if (providerId === FREEBUFF_PROVIDER_ID) return automatic;
      if (providerId === "capy") {
        const key = await opts.secrets.get("capy.apiKey");
        return key ? { ...automatic, CAPY_API_KEY: key } : undefined;
      }
      const agent = opts.settings.get().providers.acpAgents.find((a) => a.id === providerId);
      if (!agent?.envKeys.length) return undefined;
      const values: Record<string, string> = {};
      for (const env of agent.envKeys) {
        const value = await opts.secrets.get(acpSecretKey(agent.id, env));
        if (value) values[env] = value;
      }
      return Object.keys(values).length ? values : undefined;
    },
    toolServers: (session) => agentConfig.toolServers(session),
    log: opts.log,
  });
  // Before the session service: a start in a project the start-up check hasn't reached checks it.
  const redetector = new ProjectRedetector({
    projects,
    store: opts.store,
    repo: sessionRepo,
    onGithubChanged: (projectId) => github.sync.soon(projectId, { now: true }),
    onGithubPending: (projectId) => {
      const project = projects.get(projectId);
      if (isFactoryMode(project.autonomyMode)) return factory.soon(projectId);
      factory.ctx.move
        ?.finish(project)
        .catch((error: unknown) => opts.log?.(`moving to GitHub: ${errorMessage(error)}`));
    },
    log: opts.log,
  });
  // One sampler for the System panel and admission pressure for turns and heavy builds.
  const systemUsage = new SystemUsageSampler();
  const machinePressure = new MachinePressureMonitor({
    ...opts.machinePressure,
    probe:
      opts.machinePressure?.probe ??
      (async () => {
        const usage = await systemUsage.sample();
        return {
          cpuPercent: usage.cpu.percent,
          availableBytes: Math.max(0, usage.memory.totalBytes - usage.memory.usedBytes),
          totalBytes: usage.memory.totalBytes,
        };
      }),
    log: opts.log,
  });
  // Detection only: the GPU probe never installs a driver or a runtime.
  const gpu = new GpuProbeService({ exec });
  const diagnostics = new DiagnosticsService(opts.db);
  const turnLimit = new SharedTurnLimit({
    repo: sessionRepo,
    settings: opts.settings,
    machine:
      opts.turnLimit?.machine ??
      (async () => {
        const usage = await systemUsage.sample();
        return {
          freeBytes: Math.max(0, usage.memory.totalBytes - usage.memory.usedBytes),
          cores: usage.cpu.cores,
        };
      }),
    pressure: () => machinePressure.snapshot(),
    onPressureChange: (listener) => machinePressure.onChange(() => listener()),
    parallelTurns: (session) => {
      const provider = runners
        .forSession(session.id)
        .providers()
        .find((p) => p.id === session.provider);
      return listedModel(provider, session.model)?.parallelTurns;
    },
    onSlot: (id) => sessions?.onTurnSlot(id),
    hasWork: (id) => !sessions || sessions.hasPendingTurn(id),
    ...(opts.turnLimit?.retryMs ? { retryMs: opts.turnLimit.retryMs } : {}),
    log: opts.log,
  });
  sessions = new SessionService({
    workflowSkillsHome,
    repo: sessionRepo,
    store: opts.store,
    projects,
    runner: opts.runner,
    runners,
    inbox,
    artifacts,
    settings: opts.settings,
    launcher,
    outbox,
    questions,
    tokens: mcpTokens,
    utility,
    memory,
    sandboxes,
    projectChecks: redetector,
    turnLimit,
    pathClaims,
    onLimitedTakeover: (id) => limited?.userTookOver(id),
    log: opts.log,
    ready: () => {
      // The checks are about this computer: they say nothing about a remote runner's agents.
      if (opts.settings.get().worktrees.remoteOnly !== "off") return null;
      const checks = setup.lastStatus?.checks;
      return checks
        ? new Set(
            checks
              .filter((c) => c.installed && c.loggedIn && c.fix?.kind !== "upgrade")
              .map((c) => c.id),
          )
        : null;
    },
  });
  // One set of heavy-build slots per project: session checks and the factory's merge-gate
  // checks count against the same `maxConcurrentBuilds` lanes, read from the project's folder.
  const buildLanes = new BuildLanes(
    (projectId) => {
      try {
        const project = projects.get(projectId);
        return readProjectConfig(project.path)?.maxConcurrentBuilds ?? DEFAULT_BUILD_LIMIT;
      } catch {
        return DEFAULT_BUILD_LIMIT;
      }
    },
    () => resolveBuildLanes(opts.settings.get().limits.buildLanes),
    () => machinePressure.snapshot(),
    (listener) => machinePressure.onChange(() => listener()),
  );
  const checksLoop = new ChecksLoop({
    db: opts.db,
    store: opts.store,
    repo: sessionRepo,
    project: (id) => {
      try {
        return projects.get(id);
      } catch {
        return undefined;
      }
    },
    runnerOf: (id) => runners.forSession(id),
    send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
    hasPendingMessage: (id) => sessions.hasOutbox(id) || sessions.isDelivering(id),
    lanes: buildLanes,
    log: opts.log,
  });
  sessions.setCheckRuns(checksLoop);
  const hooksLoop = new HooksLoop({
    store: opts.store,
    repo: sessionRepo,
    project: (id) => {
      try {
        return projects.get(id);
      } catch {
        return undefined;
      }
    },
    runnerOf: (id) => runners.forSession(id),
    log: opts.log,
  });
  const backgrounds = new BackgroundCommands({
    store: opts.store,
    repo: sessionRepo,
    project: (id) => {
      try {
        return projects.get(id);
      } catch {
        return undefined;
      }
    },
    runnerOf: (id) => runners.forSession(id),
    send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
    // Performance mode (#8): while session starts occupy the machine, background caps drop.
    busy: (id) => startSlots.busy(runners.forSession(id).runnerId() ?? "home"),
    // The box-wide lane (#86 review): cores−1 unless CODEDEN_BACKGROUND_GLOBAL sizes it.
    globalLimit: () => defaultBackgroundGlobalLimit(),
    artifacts,
    codedenHome: opts.paths.home,
    log: opts.log,
  });
  sessions.setBackgrounds(backgrounds);
  const notes = new SessionNotes({
    store: opts.store,
    repo: sessionRepo,
    send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
    log: opts.log,
  });
  const delegate = new DelegateService({
    db: opts.db,
    store: opts.store,
    repo: sessionRepo,
    projects,
    sessions,
    providersOf: (sessionId) => runners.forSession(sessionId).providers(),
    ...opts.delegate,
    log: opts.log,
  });
  const queue = new QueueService({
    outbox,
    repo: sessionRepo,
    sessions,
    artifacts,
    providers: (sessionId) => runners.forSession(sessionId).providers(),
  });
  const lifecycle = new SessionLifecycle({
    db: opts.db,
    store: opts.store,
    repo: sessionRepo,
    sessions,
    turnSettled: (id) => sessions?.turnSettled(id),
    settings: opts.settings,
    utility,
    tokens: mcpTokens,
    pathClaims,
    ...(opts.presence ? { presence: opts.presence } : {}),
    log: opts.log,
  });
  const bitbucket = new BitbucketService({
    db: opts.db,
    store: opts.store,
    projects,
    secrets: opts.secrets,
    fetch: opts.github?.fetch,
    baseUrl: opts.github?.baseUrl,
    idleIntervalMs: opts.github?.idleIntervalMs,
    activeIntervalMs: opts.github?.activeIntervalMs,
    log: opts.log,
  });
  const azure = new AzureDevOpsService({
    secrets: opts.secrets,
    exec,
    db: opts.db,
    store: opts.store,
    projects,
    fetch: opts.azure?.fetch,
    apiVersion: opts.azure?.apiVersion,
    idleIntervalMs: opts.github?.idleIntervalMs,
    activeIntervalMs: opts.github?.activeIntervalMs,
    log: opts.log,
  });
  const local = new LocalWork({
    db: opts.db,
    events: opts.store,
    projects,
    repo: sessionRepo,
    artifacts,
    exec,
    home: opts.paths.home,
    runner: opts.runner,
    runners,
    log: opts.log,
  });
  const github = new GithubService({
    local,
    db: opts.db,
    store: opts.store,
    projects,
    repo: sessionRepo,
    runner: opts.runner,
    runners,
    artifacts,
    inbox,
    exec,
    secrets: opts.secrets,
    home: opts.paths.home,
    git: gitBroker,
    bitbucket,
    azure,
    settings: opts.settings,
    // Merge-fix fixer sessions go through the normal session rails (#130).
    mergeFixSessions: {
      start: (req) => sessions.start(req),
      send: (id, text) =>
        sessions.send(
          id,
          { input: { text, attachments: [], from: "codeden" }, whenBusy: "queue" },
          "codeden",
        ),
    },
    // The work queue's row actions ride the PM notice rail and the factory, both created
    // below; the getters run only when an action is taken (the automations pattern).
    pmRail: () => services.orchestration,
    factoryRail: () => ({
      itemForWork: (projectId, kind, number) =>
        services.factory.itemForWork(projectId, kind, number),
      admit: (projectId, itemId) => services.factory.admit(projectId, { itemId }, "user"),
      tick: (projectId) => services.factory.checkNow(projectId),
      takeIn: (projectId, kind, number) => services.factory.startWork(projectId, kind, number),
    }),
    gitea,
    ...opts.github,
    log: opts.log,
  });
  // The tech-debt view reads the same GitHub projections the work queue does; the ledger
  // lives in its own projection, written with its events (#201).
  const techDebt = new TechDebtService({
    db: opts.db,
    store: opts.store,
    projects,
    github: github.data,
  });
  // GitLab owns no credentials here: every call is a glab process, signed in by glab itself.
  const gitlab = new GitLabService({
    glab: new Glab({ exec }),
    projects: () => projects.list({ includeArchived: true }),
    exec,
    env: process.env,
    log: opts.log,
  });
  // The factory and issue triage share it, so both trust the same issue authors.
  const factoryGithub =
    opts.factory?.github ??
    new RoutedFactoryPort(
      new GithubFactoryPort(github),
      new LocalFactoryPort(local, commitVisionWith(exec, opts.paths.home)),
    );
  const trustedAuthors = projectTrustedAuthors(projects);
  const setup = new SetupService({
    exec,
    settings: opts.settings,
    // Tests that bring their own `exec` fake every CLI; the look-up goes through it too.
    locate: opts.locate ?? (opts.exec ? execLocate(opts.exec) : undefined),
    refreshPath: opts.refreshPath,
    userHome,
    // After an install or a login is re-checked, the runner's model lists follow.
    onChecked: () => redetectProviders(opts.runner, opts.log),
  });
  const claudeSdk = new ClaudeSdkService({ depsDir: opts.paths.deps, log: opts.log });
  const localStt = new LocalSttService({
    runtimeDir: join(opts.paths.deps, "whisper"),
    modelsDir: join(opts.paths.models, "whisper"),
    settings: opts.settings,
    ...opts.localStt,
    log: opts.log,
  });
  const localTts = new LocalTtsService({
    runtimeDir: join(opts.paths.deps, "tts"),
    modelsDir: join(opts.paths.models, "tts"),
    settings: opts.settings,
    ...opts.localTts,
    log: opts.log,
  });
  const loops: SessionLoops = new SessionLoops({
    db: opts.db,
    store: opts.store,
    repo: sessionRepo,
    project: (id) => {
      try {
        return projects.get(id);
      } catch {
        return undefined;
      }
    },
    provider: (session) =>
      runners
        .forSession(session.id)
        .providers()
        .find((p) => p.id === session.provider),
    globalStop: () => opts.settings.get().factory.killSwitch,
    send: (id, input) => sessions.send(id, { input, whenBusy: "reject" }, "codeden"),
    hasPendingMessage: (id) => sessions.hasOutbox(id) || sessions.isDelivering(id),
    dropQueued: (id, text) => sessions.dropQueuedText(id, "codeden", text),
    overBudget: (session) => factoryOverBudget(session),
    checksRunning: (id) => checksLoop.isRunning(id),
    now: opts.automations?.now,
    log: opts.log,
  });
  const automations = new AutomationService({
    loops,
    db: opts.db,
    store: opts.store,
    settings: opts.settings,
    projects,
    sessions,
    repo: sessionRepo,
    inbox,
    orchestration: () => services.orchestration,
    github: factoryGithub,
    home: opts.paths.home,
    ...opts.automations,
    log: opts.log,
  });
  const localUsage = new LocalUsage({
    cacheFile: join(opts.paths.home, "usage-local-cache.json"),
    codeden: codeDenLink(opts.db),
    log: opts.log,
  });
  const usage = new UsageService({
    db: opts.db,
    store: opts.store,
    local: localUsage,
    settingsFile: join(opts.paths.home, "usage-settings.json"),
    billing: async () => (setup.lastStatus ? billingFromSetup(setup.lastStatus) : {}),
    log: opts.log,
  });
  // Model health (#80): one registry for the whole server, persisted in `model_health`.
  // The probe honours `capabilities.healthProbe`: a minimal one-shot request (OpenCode's
  // shares its one utility server) or, where that is all there is, the provider's catalog.
  // A provider with neither is never declared recovered on a guess.
  const modelHealth = new ModelHealth({ store: new ModelHealthStore(opts.db) });
  const healthOneShot = runnerOneShot(opts.runner);
  const healthProbe = async (target: {
    provider: string;
    model: string | null;
  }): Promise<boolean | undefined> => {
    const provider = opts.runner.providers().find((p) => p.id === target.provider);
    if (!provider) return false;
    if (provider.capabilities.healthProbe === "one-shot") {
      try {
        const text = await healthOneShot.oneShot(target.provider, {
          prompt: "Reply with OK.",
          model: target.model ?? undefined,
          timeoutMs: 15_000,
        });
        return text.trim().length > 0;
      } catch {
        return false;
      }
    }
    if (provider.capabilities.healthProbe === "catalog") {
      return target.model
        ? findModel(provider, target.model) !== undefined
        : provider.models.length > 0;
    }
    // No probe capability: cannot tell either way. Undefined records nothing, so the bench
    // is neither extended nor cleared by non-attempts (#112 review).
    return undefined;
  };
  const orchestration = new OrchestrationService({
    enterLimited: (id, entry) => limited?.enter(id, entry),
    db: opts.db,
    store: opts.store,
    repo: sessionRepo,
    sessions,
    projects,
    inbox,
    settings: opts.settings,
    runner: opts.runner,
    artifacts,
    github: opts.orchestration?.github ?? new GithubServicePort(github),
    trustedAuthors,
    automation: opts.orchestration?.automation ?? automations,
    timezone: () => usage.timezone(),
    // The factory is created below; a role's fallback and the digest ask it when needed.
    readyProviders: async () =>
      (await factory.providerChoices()).flatMap((c) => (c.runnable ? [c.id] : [])),
    modelHealth,
    healthProbe,
    factoryLoop: (projectId) => factory.loopSummary(projectId),
    options: opts.orchestration,
    log: opts.log,
  });
  const incomeGoal = new IncomeGoalService({
    settings: opts.settings,
    publish: (settings) =>
      opts.store.append([{ type: "settings.updated", sessionId: null, payload: { settings } }]),
  });
  const providerHistory = new ProviderHistoryService({ db: opts.db, runner: opts.runner, runners });
  const modelProviders = new ModelProviderService({
    settings: opts.settings,
    home: opts.paths.home,
    userHome,
    ...(opts.routers?.fetch ? { fetch: opts.routers.fetch } : {}),
    ...(opts.log ? { log: opts.log } : {}),
  });
  const routers = new RouterService({
    settings: opts.settings,
    store: opts.store,
    secrets: opts.secrets,
    ...(opts.routers?.fetch ? { fetch: opts.routers.fetch } : {}),
    ...(opts.routers?.onChanged ? { onChanged: opts.routers.onChanged } : {}),
    ...(opts.log ? { log: opts.log } : {}),
  });
  const worktreeCleanup = new WorktreeCleanup({
    meter,
    repo: sessionRepo,
    projects,
    runner: opts.runner,
    runners,
    store: opts.store,
    settings: () => opts.settings.get(),
    stopSession: (id) => (sessions as SessionService).stop(id),
    liveTokenSessions: () => mcpTokens.liveSessionIds(),
    hasLease: (id) =>
      (sessions as SessionService).isDelivering(id) ||
      (sessions as SessionService).hasPendingTurn(id) ||
      checksLoop.isRunning(id),
    // A session with a queued message, a launch or a pending start keeps its worktree.
    hasPendingWork: (id) => (sessions as SessionService).hasPendingTurn(id),
    // While session starts hold this runner's slots (#114), automatic removals wait.
    saturated: (id) => startSlots.busy(runners.forSession(id).runnerId() ?? "home"),
    restore: async (id) => {
      await launcher.restoreWorktree(sessionRepo.get(id));
    },
    home: opts.paths.home,
    sandboxes,
    inbox,
    ...opts.worktreeCleanup,
    log: opts.log,
  });
  const sessionArchive = new SessionArchive(opts.db, {
    archivesDir: opts.paths.archives,
    pace: requestPace,
    ...opts.sessionArchive,
    log: opts.log,
  });
  const previews = new FactoryPreviews(
    projects,
    new Checkout(opts.paths.home, exec),
    () => opts.settings.get().factory,
  );
  const factory = new FactoryService({
    onMerged: (id) => previews.merged(id),
    move: (items) =>
      new LocalMove({
        work: local,
        items,
        events: opts.store,
        repo: sessionRepo,
        github,
        exec,
        globalStop: () => opts.settings.get().factory.killSwitch,
        log: opts.log,
      }),
    placement: (project, id, trusted) =>
      sandboxes.pools.capacity(project, sandboxes.target(project), id, trusted),
    db: opts.db,
    store: opts.store,
    projects,
    repo: sessionRepo,
    sessions,
    runner: opts.runner,
    usage,
    inbox,
    notify: (draft, wake) => orchestration.notify(draft, wake),
    settings: opts.settings,
    exec,
    github: factoryGithub,
    pathClaims,
    complete: (job, system, prompt) => utility.complete(job, system, prompt),
    runnerAudit: runnerAudit(sessionRepo, runners, sandboxes),
    runCheck: runnerCheck(sessionRepo, runners, sandboxes, (id) => {
      try {
        return buildCacheEnv(projects.get(id));
      } catch {
        return undefined;
      }
    }),
    lanes: buildLanes,
    archiveSession: (id) => worktreeCleanup.archiveFactory(id),
    options: opts.factory,
    log: opts.log,
  });
  // A factory session's goal stops with the project's daily factory budget (#85):
  // the same spend and limits the factory loop pauses on.
  const factoryOverBudget = async (session: Session) => {
    if (!session.projectId || !isFactorySession(session)) return null;
    let project: Project;
    try {
      project = projects.get(session.projectId);
    } catch {
      return null;
    }
    if (!project.factoryLimits) return null;
    const status = await factory.status(session.projectId);
    return budgetExceeded(status.spendToday, project.factoryLimits);
  };
  const goalLoop = new GoalLoop({
    db: opts.db,
    store: opts.store,
    repo: sessionRepo,
    project: (id) => {
      try {
        return projects.get(id);
      } catch {
        return undefined;
      }
    },
    providers: () => opts.runner.providers(),
    settings: () => opts.settings.get(),
    utility,
    send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
    hasPendingMessage: (id) => sessions.hasOutbox(id) || sessions.isDelivering(id),
    // Verify waits for the checks loop's fresh run instead of judging the previous one.
    checksRunning: (id) => checksLoop.isRunning(id),
    factoryOverBudget,
    log: opts.log,
  });
  const factorySetup = new FactorySetupService({
    exec,
    projects,
    redetector,
    github,
    factory,
    questions,
    question: (sessionId, requestId) => questionItem(opts.db, sessionId, requestId),
    globalStop: () => opts.settings.get().factory.killSwitch,
    signInCommand: () => setup.loginCommand("gh").command,
    home: opts.paths.home,
    projectsDir,
    prices: () => usage.settings().prices,
    started: new StartedRepositories(opts.db, opts.store),
  });
  const globalStop = () => opts.settings.get().factory.killSwitch;
  const signInCommand = () => setup.loginCommand("gh").command;
  const tutorial = new TutorialService({
    tutorials: new TutorialStore(opts.db, opts.store),
    events: opts.store,
    store: opts.store,
    readiness: {
      exec,
      home: opts.paths.home,
      setup,
      github,
      factory,
      signInCommand,
      globalStop,
    },
    setup: factorySetup,
    service: factory,
    factory: factory.ctx,
    projects,
    github,
    previews,
    usage,
    projectsDir,
    log: opts.log,
  });
  const unwatchedApprovals = new UnwatchedApprovals({
    store: opts.store,
    repo: sessionRepo,
    projects,
    inbox,
    respond: (id, req) => (sessions as SessionService).respond(id, req),
    ...opts.unwatchedApprovals,
    log: opts.log,
  });
  const browser = new BrowserService({
    runner: opts.runner,
    runners,
    repo: sessionRepo,
    settings: () => opts.settings.get(),
    log: opts.log,
  });
  // The limited state (#89): its resume gate re-checks the data policy, the factory's
  // provider availability and the model health registry (#80) before anything is sent again.
  const factoryNow = opts.factory?.now;
  limited = new SessionLimited({
    store: opts.store,
    repo: sessionRepo,
    gate: createResumeGate({
      projects,
      providerInfo: (session) =>
        runners
          .forSession(session.id)
          .providers()
          .find((p) => p.id === session.provider),
      providerUnavailable: (provider, model) => factory.modelUnavailable(provider, model),
      healthBenched: (provider, model) => {
        if (!modelHealth.isBenched({ provider, model })) return null;
        const record = modelHealth.get({ provider, model });
        if (!record?.benchedUntil) return null;
        return {
          reason: record.reason || "benched by the health registry",
          until: record.benchedUntil,
        };
      },
    }),
    send: (id, input) =>
      (sessions as SessionService).send(id, { input, whenBusy: "queue" }, "codeden"),
    flush: (id) => (sessions as SessionService).flushOutbox(id),
    stopSession: (id) => (sessions as SessionService).stop(id),
    ...(factoryNow ? { now: () => factoryNow().getTime() } : {}),
    log: opts.log,
  });
  const limitedService = limited;
  const services: AppServices = {
    decisions,
    db: opts.db,
    store: opts.store,
    settings: opts.settings,
    paths: opts.paths,
    runner: opts.runner,
    runners,
    sandboxes,
    secrets: opts.secrets,
    utility,
    projects,
    minecraftToolchain: new MinecraftToolchain({ exec }),
    linuxToolchain: new LinuxToolchain({ exec }),
    webToolchain: new WebToolchain(),
    iosToolchain: new IosToolchain({ exec }),
    androidToolchain: new AndroidToolchain({ exec }),
    gameToolchain: new GameToolchain({ runner: opts.runner }),
    redetector,
    sessionRepo,
    sessions,
    turnLimit,
    systemUsage,
    machinePressure,
    gpu,
    diagnostics,
    queue,
    lifecycle,
    recovery: new SessionRecovery({
      repo: sessionRepo,
      sessions,
      launcher,
      runner: opts.runner,
      runners,
      sweepVendorHistory: (runner, skip) => providerHistory.sweep(runner, skip),
      log: opts.log,
    }),
    inbox,
    chatBridge,
    memory,
    inboxSettler: new RunFailedSettler({
      store: opts.store,
      repo: sessionRepo,
      inbox,
      factoryItems: (projectId) => factory.data.items(projectId),
      log: opts.log,
    }),
    artifacts,
    /** Attachments uploaded in the app before the message that sends them. */
    uploads,
    browser,
    appTest: new AppTestService({
      runner: opts.runner,
      runners,
      db: opts.db,
      store: opts.store,
      repo: sessionRepo,
      projects,
      artifacts,
      browser,
      artifactsDir: opts.paths.artifacts,
      home: opts.paths.home,
      log: opts.log,
    }),
    updates: createUpdates(opts),
    cliUpdates: new CliUpdateService({
      setup,
      exec,
      home: userHome,
      enabled: () =>
        opts.settings.get().updates.mode !== "off" && process.env.CODEDEN_UPDATE_CHECK !== "0",
      fetch: opts.updates?.fetch,
    }),
    images: new ImageService({
      registry: opts.imageEngines ?? defaultImageEngines(opts.secrets),
      settings: opts.settings,
      artifacts,
      repo: sessionRepo,
      usageFile: join(opts.paths.home, "image-usage.json"),
      onUsageReset: (reset) =>
        reportFileReset(reset, FILE_RESET_NOTICES.imageUsage, { store: opts.store, log: opts.log }),
      generatedDir: join(opts.paths.home, "generated"),
      remoteWorkspace: (session) => remoteWorkspaceFs({ runner: opts.runner, runners }, session),
      log: opts.log,
    }),
    voice: new VoiceService({
      secrets: opts.secrets,
      settings: opts.settings,
      local: localStt,
      hints: new DictationHints({
        db: opts.db,
        findSession: (id) => sessionRepo.find(id)?.session,
        findProject: (id) => {
          try {
            return projects.get(id);
          } catch {
            return undefined;
          }
        },
      }),
      ...opts.voice,
    }),
    localStt,
    localTts,
    setup,
    claudeSdk,
    usage,
    factory,
    factorySetup,
    tutorial,
    den: new DenService({ db: opts.db, factory: factory.ctx }),
    denSwitches: new DenSwitches(factory),
    previews,
    worktreeCleanup,
    requestPace,
    sessionArchive,
    unwatchedApprovals,
    generatedImages: new GeneratedImages({
      db: opts.db,
      store: opts.store,
      repo: sessionRepo,
      artifacts,
      runner: opts.runner,
      runners,
      log: opts.log,
    }),
    mcpOutputs: new McpOutputs({
      db: opts.db,
      store: opts.store,
      repo: sessionRepo,
      artifacts,
      runner: opts.runner,
      runners,
      log: opts.log,
    }),
    prFeedback: new PrFeedbackService({
      store: opts.store,
      repo: sessionRepo,
      settings: () => opts.settings.get(),
      send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
      trustedAuthors,
      log: opts.log,
    }),
    prWatch: new PrWatchService({
      store: opts.store,
      repo: sessionRepo,
      inbox,
      killed: (id) => opts.settings.get().factory.killSwitch || projects.get(id).killSwitch,
      send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
      trustedAuthors,
      log: opts.log,
    }),
    providerHistory,
    routers,
    modelProviders,
    checksLoop,
    circlesGuard: new CirclesGuard({
      store: opts.store,
      repo: sessionRepo,
      send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
      steer: (id, input) => sessions.send(id, { input, whenBusy: "steer" }, "codeden"),
      canSteer: (id) => sessions.canSteer(id),
      interrupt: (id) => sessions.interruptKeepingQueue(id),
      hasPendingMessage: (id) => sessions.hasOutbox(id) || sessions.isDelivering(id),
      issueBody: (projectId, number) => github.data.issue(projectId, number)?.body ?? null,
      run: (id) => automations.runs.find(id),
      projectConfig: (projectId) => {
        try {
          return readProjectConfig(projects.get(projectId).path);
        } catch {
          return null;
        }
      },
      log: opts.log,
    }),
    heldPathGuard: new HeldPathGuard({
      store: opts.store,
      repo: sessionRepo,
      pathClaims,
      log: opts.log,
    }),
    buildLanes,
    hooksLoop,
    goalLoop,
    loops,
    backgrounds,
    notes,
    delegate,
    autoRetry: new AutoRetry({
      db: opts.db,
      store: opts.store,
      repo: sessionRepo,
      inbox,
      settings: () => opts.settings.get(),
      send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
      ...opts.autoRetry,
      enterLimited: (id, entry) => limitedService.enter(id, entry),
      log: opts.log,
    }),
    startRetry: new StartRetry({
      store: opts.store,
      repo: sessionRepo,
      launcher,
      slots: startSlots,
      runner: opts.runner,
      runners: runners,
      log: opts.log,
    }),
    autoCompact: new AutoCompact({
      store: opts.store,
      repo: sessionRepo,
      settings: () => opts.settings.get(),
      compact: (id) => sessions.compact(id),
      hasPendingMessage: (id) => sessions.hasOutbox(id) || sessions.isDelivering(id),
      isChecking: (id) => checksLoop.isRunning(id),
      ...opts.autoCompact,
      log: opts.log,
    }),
    limited: limitedService,
    configFiles: new ConfigFiles({
      projects,
      home: userHome,
      backupDir: join(opts.paths.backups, "files"),
    }),
    agentConfig,
    github,
    techDebt,
    azure,
    bitbucket,
    gitlab,
    orchestration,
    incomeGoal,
    automations,
    userHome,
    questions,
    mcpTokens,
    workbench: new WorkbenchService({
      db: opts.db,
      repo: sessionRepo,
      runner: opts.runner,
      runners,
      projects,
      git: gitBroker,
    }),
    tools: undefined as unknown as ToolRegistry,
    workspaceFs: (session) =>
      workspaceFsFor({ runner: opts.runner, runners, home: opts.paths.home }, session),
  };
  services.tools = new ToolRegistry(allTools, services, opts.log);
  return services;
}

/** The built-in image engines, reading Gemini and OpenAI keys from the OS keychain. */
function defaultImageEngines(secrets: SecretStore): ImageEngineRegistry {
  const key = (name: "gemini.apiKey" | "openai.apiKey") => async () =>
    (await secrets.get(name)) ?? undefined;
  return createImageEngineRegistry({
    gemini: { apiKey: key("gemini.apiKey") },
    openai: { apiKey: key("openai.apiKey") },
  });
}

/** npm self-update for `codeden`, or the desktop app's own updater when it hosts the server. */
function createUpdates(opts: ServicesOptions): Updates {
  const common = {
    mode: () => opts.settings.get().updates.mode,
    checksDisabled: process.env.CODEDEN_UPDATE_CHECK === "0",
    notes: notesSources(),
    fetch: opts.updates?.fetch,
    intervalMs: opts.updates?.intervalMs,
    log: opts.log,
  };
  const desktop = opts.selfUpdate?.desktop;
  if (desktop) return new DesktopUpdateService({ ...common, desktop });
  return new UpdateService({
    ...common,
    home: opts.paths.home,
    host: opts.selfUpdate,
    registry: updateRegistry(),
  });
}
