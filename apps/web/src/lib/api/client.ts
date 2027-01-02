import type {
  AcpRegistryResponse,
  AgentAct,
  AndroidToolchainResponse,
  AnswerInboxResponse,
  ArchivedSessionsPage,
  ArchivedSessionsQueryInit,
  ArchiveSessionResponse,
  AttachmentUpload,
  BoxAccountRequest,
  BoxAccountResult,
  ClaudeSdkStatus,
  CliUpdateRequest,
  CliUpdateStatus,
  CompactSessionResponse,
  ConflictRecord,
  CreateProjectRequest,
  CreateProjectResponse,
  DailyControlSummary,
  DelegateChild,
  DenNewProjectResult,
  DenResumeResult,
  DenSnapshot,
  DenStopResult,
  DiffResult,
  DiffScope,
  DisconnectGithubResponse,
  DismissInboxResponse,
  ExecutionBackendsResponse,
  ForkSessionRequest,
  ForkSessionResponse,
  FsCreateDirectoryRequest,
  FsCreateDirectoryResponse,
  FsListResponse,
  GameToolchainResponse,
  GitCommitRequest,
  GitCommitResponse,
  GitCommitsResponse,
  GitPushRequest,
  GitPushResponse,
  GitStashList,
  GitStashRequest,
  GitStatusResponse,
  GpuProbe,
  HandoffSessionRequest,
  HandoffSessionResponse,
  HideProviderHistoryResponse,
  InboxAnswer,
  InboxItem,
  IosToolchainResponse,
  KillSwitchMode,
  LimitedAction,
  LinuxToolchainResponse,
  ListDecisionsResponse,
  LoginCommandResponse,
  LoginToolId,
  MinecraftToolchainResponse,
  Project,
  ProjectChecksResponse,
  ProjectDevServerResponse,
  ProjectModelsResponse,
  ProviderHistoryResponse,
  RecordDecisionRequest,
  RecordDecisionResponse,
  RefreshModelsResponse,
  RefreshProjectResponse,
  ResolveConflictRequestInit,
  ResolveConflictResponse,
  RestoreFilesRequest,
  RestoreFilesResponse,
  RestoreInboxResponse,
  ReviewSessionRequest,
  ReviewSessionResponse,
  RewindPreviewResponse,
  RewindSessionRequest,
  RewindSessionResponse,
  Role,
  RuntimeResponse,
  Session,
  SessionDetail,
  SessionFileContent,
  SessionFileList,
  SessionLoop,
  SessionSnapshot,
  SessionSnapshotQuery,
  SessionTranscriptExport,
  Settings,
  SettingsPatch,
  SetupStatus,
  SlashCommand,
  Snapshot,
  SpeechSummaryResponse,
  StartLoopRequest,
  StartSessionRequestInit,
  StartSessionResponse,
  StorageCancelResult,
  StorageReport,
  SystemUsage,
  TerminalRunCheckResponse,
  ToolKind,
  ToolOutputResponse,
  TranscriptMessage,
  TranscriptSearchKind,
  TranscriptSearchResponse,
  UiServerMessage,
  UpdateProjectDevServerRequest,
  UpdateProjectRequest,
  UpdateSessionRequest,
  UpdateStatus,
  UserInputInit,
  WorkspaceAction,
  WorkspaceResult,
  WorktreeCleanupReport,
  WriteSessionFileRequest,
  WriteSessionFileResponse,
} from "@codeden/contracts";
import type { AutomationsApi } from "./automations-api";
import type { ChatBridgeApi } from "./chat-bridge-api";
import type { FactoryApi } from "./factory-api";
import type {
  AgentConfigApi,
  BrowserApi,
  GithubApi,
  ImagesApi,
  OrchestrationApi,
  RoutersApi,
  SecretsApi,
  VoiceApi,
} from "./feature-apis";
import type { AuthApi, NetworkApi } from "./network-api";
import type { PhoneNotificationsApi } from "./phone-notifications-api";
import type { QueueApi } from "./queue-api";
import type { RemoteAgentsApi } from "./remote-agents-api";
import type { TutorialApi } from "./tutorial-api";
import type { MentionCandidate, OpenTerminalOptions, TerminalChannel } from "./types";
import type { UpdatesApi } from "./updates-api";

/** How a message is delivered while a turn is running. */
export type SendMode = "send" | "queue" | "steer";

/** Messages for one watched session transcript. */
export type TranscriptWatchMessage =
  TranscriptMessage | { type: "transcript_resync"; sessionId: string; seq: number };

/** A transcript search (`GET /api/search/transcripts`): one page, newest matches first. */
export interface TranscriptSearchRequest {
  q: string;
  projectId?: string;
  /** Only this session (the in-session prompt jump). */
  sessionId?: string;
  /** Only sessions with this role. */
  role?: Role;
  /** Only items of these kinds. */
  kinds?: TranscriptSearchKind[];
  /** Only tool calls of these kinds (implies tool calls). */
  toolKinds?: ToolKind[];
  /** Only items created at or after this ISO timestamp. */
  from?: string;
  /** Only items created at or before this ISO timestamp. */
  to?: string;
  /** False leaves out archived sessions (they are included by default). */
  includeArchived?: boolean;
  /** The previous page's `nextCursor`. */
  cursor?: string;
  /** Most hits (1–100, default 20). */
  limit?: number;
}

/** Resolve an inbox item; approvals and questions carry the agent `response`. */
export interface InboxResolution {
  status?: "resolved" | "dismissed";
  response?: RuntimeResponse;
  note?: string;
}

/**
 * Everything the UI asks of the server. Two implementations: `createHttpClient` (fetch +
 * WebSocket against the real server) and `createMockClient` (rich fixtures, scripted live
 * events). Screens only ever talk to this interface.
 */
export interface CodeDenClient {
  readonly kind: "http" | "mock";

  // Realtime (§6): snapshot, then subscribe from its seq.
  getSnapshot(): Promise<Snapshot>;
  /**
   * A session's transcript: the whole session, or with `query.turns` its latest root turns
   * (`before` pages back, `item` reaches back to an item).
   */
  getSessionSnapshot(sessionId: string, query?: SessionSnapshotQuery): Promise<SessionSnapshot>;
  /**
   * Subscribe to the live event stream (domain events; the mock also sends agent events).
   * Calling it again replaces the subscription. Returns an unsubscribe function.
   */
  subscribe(fromSeq: number, onMessage: (msg: UiServerMessage) => void): () => void;
  /**
   * Watch one session's transcript from `fromSeq` (its snapshot seq). The first message, which
   * can be empty, brings it up to date; so does the first after a lost connection. Returns unwatch.
   */
  watchSession(
    sessionId: string,
    fromSeq: number,
    onMessage: (msg: TranscriptWatchMessage) => void,
  ): () => void;
  /**
   * Follow what the agents of these sessions do, to name it: first what each is in now, then every
   * act, without the text as it is written. Returns unfollow.
   */
  watchActivity(
    sessionIds: readonly string[],
    onActs: (acts: readonly AgentAct[]) => void,
  ): () => void;

  /** Live connection state of the realtime socket. Returns an unsubscribe function. */
  onConnectionChange(listener: (state: "connecting" | "open" | "closed") => void): () => void;

  // Sessions and turns.
  getSessionDetail(sessionId: string): Promise<SessionDetail>;
  /**
   * These sessions, archived or not (at most `SESSION_LOOKUP_MAX` ids); ids that don't exist
   * are left out. For the sessions views need that the snapshot no longer carries (§6).
   */
  getSessions(sessionIds: readonly string[]): Promise<Session[]>;
  /** Delegate children of a parent session (read-only: session rows + usage + record). */
  getDelegateChildren(sessionId: string): Promise<DelegateChild[]>;
  /**
   * A page of a project's archived agent sessions, most recently archived first. The snapshot
   * carries only the recent ones (§6).
   */
  listArchivedSessions(
    projectId: string,
    query?: ArchivedSessionsQueryInit,
  ): Promise<ArchivedSessionsPage>;
  /**
   * The output the server stored for a tool call, for when the transcript's copy was cut
   * (`output.truncated`): large outputs are fetched on demand, not pushed (§6).
   */
  getToolOutput(sessionId: string, itemId: string): Promise<ToolOutputResponse>;
  sendMessage(sessionId: string, input: UserInputInit, mode: SendMode): Promise<void>;
  /**
   * Upload a file attached in the composer, streamed from disk as it is (no base64), before the
   * message that sends it names it by `uploadId`. Rejects with the server's message past the
   * `attachments.maxFileMb` limit.
   */
  uploadAttachment(file: File): Promise<AttachmentUpload>;
  interrupt(sessionId: string): Promise<void>;
  /** The session's repeating prompt (`/loop`), or null. */
  getLoop(sessionId: string): Promise<SessionLoop | null>;
  startLoop(sessionId: string, request: StartLoopRequest): Promise<void>;
  stopLoop(sessionId: string): Promise<void>;
  /**
   * "Compact now": the provider compacts the conversation as a turn of its own
   * (`ProviderCapabilities.compact`). Rejects with 409 while a turn runs or messages wait.
   */
  compactSession(sessionId: string): Promise<CompactSessionResponse>;
  /**
   * In-place rewind to the end of a turn: code, conversation, or both, keeping the same
   * session. Rejects with 409 while a turn runs and when the provider can't rewind a
   * conversation (`ProviderCapabilities.rewind`).
   */
  rewindSession(sessionId: string, req: RewindSessionRequest): Promise<RewindSessionResponse>;
  /** What a code rewind to `turnId` would lose, for the confirmation dialog's list. */
  rewindPreview(sessionId: string, turnId: string): Promise<RewindPreviewResponse>;
  /**
   * A limited session's next step (#89): snooze until the reset, resume at the reset or now
   * (re-checking the data policy and provider health; a refusal comes back in the session's
   * `limited.blockedReason`), or stop. Resolves with the updated session.
   */
  limitedAction(sessionId: string, action: LimitedAction): Promise<Session>;
  respond(sessionId: string, requestId: string, response: RuntimeResponse): Promise<void>;
  startSession(input: StartSessionRequestInit): Promise<StartSessionResponse>;
  stopSession(sessionId: string): Promise<void>;
  /**
   * A new session that continues this one's conversation (the provider's fork) in a new
   * worktree started from its latest checkpoint (§9). The source is left as it is.
   */
  forkSession(sessionId: string, req?: ForkSessionRequest): Promise<ForkSessionResponse>;
  /**
   * A new session, on any provider, with this one's code as a fork has it and a brief of its
   * work as its first message instead of the conversation (§9). The source is left as it is.
   */
  handoffSession(sessionId: string, req: HandoffSessionRequest): Promise<HandoffSessionResponse>;
  /**
   * Review a session's changes (§9): a new read-only session, on the chosen provider, with its
   * code and a review brief. The source is unchanged.
   */
  reviewSession(sessionId: string, req: ReviewSessionRequest): Promise<ReviewSessionResponse>;
  /**
   * The session's transcript as Markdown, with a file name, to copy or download and share
   * outside CodeDen (§13). Every thread is included; reasoning, tool output and diffs aren't.
   */
  exportSession(sessionId: string): Promise<SessionTranscriptExport>;
  /** Hide a session and remove its worktree (§9); `force` drops uncommitted changes. */
  archiveSession(sessionId: string, opts?: { force?: boolean }): Promise<ArchiveSessionResponse>;
  unarchiveSession(sessionId: string): Promise<Session>;
  /** Cancel automatic retries of a failing worktree removal (#128); archive retries now. */
  cancelWorktreeRemoval(sessionId: string): Promise<Session>;
  /** Change model, effort or title; model and effort apply from the next turn. */
  updateSession(sessionId: string, patch: UpdateSessionRequest): Promise<Session>;
  /** Messages waiting behind a running turn: list, edit, delete, send now. */
  readonly queue: QueueApi;
  /** Full-text search over every transcript, archived sessions included (§13). */
  searchTranscripts(req: TranscriptSearchRequest): Promise<TranscriptSearchResponse>;

  // Conflicts (§8.4): persisted start requests that matched running work.
  listConflicts(query?: { projectId?: string }): Promise<ConflictRecord[]>;
  /** The decision, plus `start` to start that request instead of the saved one. */
  resolveConflict(
    conflictId: string,
    request: ResolveConflictRequestInit,
  ): Promise<ResolveConflictResponse>;

  // Inbox (§11.1).
  resolveInbox(itemId: string, resolution: InboxResolution): Promise<InboxItem>;
  /**
   * Run a failed run's session again on its provider. Rejects with the reason (and fix) when
   * the provider can't run, or with the new error when it fails again (the item then counts
   * one more attempt); resolves with the resolved item when it starts.
   */
  retryInbox(itemId: string): Promise<InboxItem>;
  /**
   * Dismiss several items in one request. Items that wait on the user (`inboxWaitsOnYou`) and
   * ids that aren't open are skipped; the answer lists the ones dismissed, for Undo.
   */
  /**
   * Bulk dismiss (§11.1); `picked`: the user selected these one by one, so high-priority items
   * that wait on them go too (never ones that need an answer).
   */
  dismissInbox(itemIds: string[], opts?: { picked?: boolean }): Promise<DismissInboxResponse>;
  /** Undo a bulk dismiss: reopen those of `itemIds` it closed that are still dismissed. */
  restoreInbox(itemIds: string[]): Promise<RestoreInboxResponse>;
  /**
   * Answer factory decisions at once (one merged question covers repeats from several
   * projects): each answer is queued to its own item's session and the item resolved with it.
   * Items that aren't factory decisions are refused, each with why; one failure never stops the
   * others.
   */
  answerInbox(answers: InboxAnswer[]): Promise<AnswerInboxResponse>;

  // Projects, automations (§10), factory.
  createProject(input: CreateProjectRequest): Promise<CreateProjectResponse>;
  /** Rename, change defaults, or pin and unpin a project (§13). */
  updateProject(projectId: string, patch: UpdateProjectRequest): Promise<Project>;
  /**
   * Where agent sessions can run (`docs/remote-runners.md` §5), each backend with the reason it
   * can't be used; with `projectId`, also whether that project may use it.
   */
  storage(): Promise<StorageReport>;
  /** Start a storage measurement now, or join the running one. */
  measureStorage(): Promise<StorageReport>;
  /** Stop a running measurement (the storage page does this when it is left). */
  cancelStorageMeasure(): Promise<StorageCancelResult>;
  boxAccount(input: BoxAccountRequest): Promise<BoxAccountResult>;
  workspaceAction(input: WorkspaceAction): Promise<WorkspaceResult>;
  /** Move every local workspace into the configured folder (#172). */
  moveWorkspaces(): Promise<WorkspaceResult>;
  /**
   * Process every finished session's worktree that is safe to remove, one result each
   * (Settings -> Storage & runners). Nothing is forced: unsaved work is kept.
   */
  cleanupWorktrees(): Promise<WorktreeCleanupReport>;
  executionBackends(query?: {
    projectId?: string;
    refresh?: boolean;
  }): Promise<ExecutionBackendsResponse>;
  /**
   * Save the manual project order (§13): every non-archived project id, exactly once.
   * Resolves with the projects in their new order.
   */
  reorderProjects(projectIds: string[]): Promise<Project[]>;
  /**
   * Detect the project folder's git checkout and GitHub remote again (§9): a folder that gained
   * a GitHub `origin` becomes a GitHub project. The project change also arrives as an event.
   */
  refreshProject(projectId: string): Promise<RefreshProjectResponse>;
  /** Make a GitHub project local-only, once its folder no longer has a GitHub `origin`. */
  disconnectGithub(projectId: string): Promise<DisconnectGithubResponse>;
  /**
   * Archive a project (§13): it leaves the project list, its automations and factory loop stop,
   * and the worktrees of its sessions that aren't working are cleaned up. Nothing in the
   * project's folder changes. Adding the same folder again restores the project. The removal
   * also arrives as a `project.archived` event. Refused (409 `project_has_active_sessions`)
   * while a session of the project is working or about to (`ACTIVE_SESSION_STATUSES`).
   */
  archiveProject(projectId: string): Promise<void>;
  /**
   * Permanently delete a `local` project's folder from disk, then archive its record (#182).
   * `confirmation` must be the project's exact name. Refused (409) for a GitHub project, an
   * already archived one, an active session (`project_has_active_sessions`), or a folder that
   * is linked, protected or overlaps another project. Its sessions' history is kept.
   */
  deleteProjectFolder(projectId: string, confirmation: string): Promise<void>;
  readonly automations: AutomationsApi;
  /** Every factory project's work today, in one answer (`GET /api/den`, §13). */
  getDen(): Promise<DenSnapshot>;
  /** A new app for the Den: its folder and the project. Its project manager sets it up from there. */
  newDenProject(name: string): Promise<DenNewProjectResult>;
  /** Stops every factory project, or only this one (`POST /api/den/stop`, §13). */
  stopDen(mode: KillSwitchMode, projectId?: string): Promise<DenStopResult>;
  /** Starts again what the Den's stop stopped, or only this one (`POST /api/den/resume`). */
  resumeDen(projectId?: string): Promise<DenResumeResult>;
  /** Autonomy modes, the vision, the factory panel and kill switches (§10.1, experimental). */
  readonly factory: FactoryApi;
  /**
   * Today's Control summary (#33): per project what went live, what is stuck and why, and
   * what needs an answer from the owner, in plain words across all projects.
   */
  dailyControlSummary(): Promise<DailyControlSummary>;
  listDecisions(projectId?: string): Promise<ListDecisionsResponse>;
  recordDecision(req: RecordDecisionRequest): Promise<RecordDecisionResponse>;
  /** The factory tutorial in the Den (§13). */
  readonly tutorial: TutorialApi;

  // Settings.
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  /** The official ACP Registry, normalized by the server; it lists agents and runs nothing. */
  getAcpRegistry(): Promise<AcpRegistryResponse>;
  /** OS keychain secrets (API keys). Values are never echoed back. */
  readonly secrets: SecretsApi;
  /** OpenAI-compatible routers added in Settings → Providers → Routers. */
  readonly routers: RoutersApi;
  /** Network access (§15.1): on/off, the password, signed-in devices. */
  readonly network: NetworkApi;
  /** Chat bridge (#272): inbox notices to Discord, Slack or Telegram. */
  readonly chatBridge: ChatBridgeApi;
  /** Phone notifications (§11.1): inbox notices to the user's ntfy or Gotify. */
  readonly phoneNotifications: PhoneNotificationsApi;
  /** Loopback-managed scoped tokens for external MCP clients (#668). */
  readonly remoteAgents: RemoteAgentsApi;
  /** Sign-in for remote devices (§15.1). */
  readonly auth: AuthApi;

  // First-run setup (§14).
  /** Detection results; `refresh` re-runs every check instead of using the cache. */
  getSetupStatus(opts?: { refresh?: boolean }): Promise<SetupStatus>;
  /**
   * Minecraft toolchain detection (JDK, Gradle wrapper, plugin.yml, server dir, Docker) for
   * the settings surface. Bounded server probes, cached per project folder until `refresh`.
   */
  getMinecraftToolchain(opts?: {
    projectId?: string;
    refresh?: boolean;
  }): Promise<MinecraftToolchainResponse>;
  /**
   * Linux toolchain detection (distro, package manager, build/test/packaging/container/
   * cross-compile, GUI, runtime, session, TUI and sandboxing tools) for the settings surface.
   * Bounded server probes, cached per project folder until `refresh`.
   */
  getLinuxToolchain(opts?: {
    projectId?: string;
    refresh?: boolean;
  }): Promise<LinuxToolchainResponse>;
  /**
   * This host's iOS/macOS toolchain detection (Xcode/xcodebuild, Swift, xtool, darwin SDK,
   * SourceKit-LSP, lldb, Simulator orchestrators, usbmuxd/usbipd, signing, resource tools,
   * Instruments, WSL) for the settings surface. Bounded server probes, cached until
   * `refresh`.
   */
  getIosToolchain(opts?: { refresh?: boolean }): Promise<IosToolchainResponse>;
  /**
   * Android toolchain detection (JDK, Android CLI, SDK tree, adb, emulator acceleration,
   * Gradle wrapper, project markers) for the settings surface. Bounded server probes,
   * cached per project folder until `refresh`.
   */
  getAndroidToolchain(opts?: {
    projectId?: string;
    refresh?: boolean;
  }): Promise<AndroidToolchainResponse>;
  /**
   * Game toolchain detection (engines and their headless build capability, Blender/REAPER,
   * git-lfs, middleware config presence, shader and profiler tools) for the settings surface.
   * Probed on the runner's machine, cached for a minute until `refresh`.
   */
  getGameToolchain(opts?: {
    projectId?: string;
    refresh?: boolean;
  }): Promise<GameToolchainResponse>;
  getCliUpdates(refresh?: boolean): Promise<CliUpdateStatus>;
  installCliUpdate(request: CliUpdateRequest): Promise<CliUpdateStatus>;
  /** The npm registry version check and self-update state (`settings.updates.mode`). */
  getUpdates(opts?: { refresh?: boolean }): Promise<UpdateStatus>;
  /** This computer's CPU, memory and GPU load, for the System panel. */
  getSystemUsage(): Promise<SystemUsage>;
  /**
   * This computer's graphics adapters and the acceleration they expose (bounded server
   * probes, cached for a minute; `refresh` re-probes). Detection only.
   */
  getGpu(opts?: { refresh?: boolean }): Promise<GpuProbe>;
  /** One-click self-update: install, restart, roll back, release notes (§16). */
  readonly updates: UpdatesApi;
  loginCommand(tool: LoginToolId): Promise<LoginCommandResponse>;
  /** Ask a provider for its models again (a model was released, the CLI was updated). */
  refreshModels(providerId: string): Promise<RefreshModelsResponse>;
  /**
   * A provider's models for one project (`capabilities.projectModels`: with the project's own
   * config); `refresh` asks the provider again.
   */
  projectModels(
    providerId: string,
    projectId: string,
    opts?: { refresh?: boolean },
  ): Promise<ProjectModelsResponse>;
  /**
   * The conversations CodeDen started that a provider's own apps still list as the user's
   * history (`capabilities.vendorHistory`). Changes nothing.
   */
  getProviderHistory(providerId: string): Promise<ProviderHistoryResponse>;
  /** Hide those conversations (archived, not deleted), after the user confirmed the list. */
  hideProviderHistory(providerId: string): Promise<HideProviderHistoryResponse>;
  /** Claude Code support: the Claude Agent SDK, installed on demand into `<home>/deps`. */
  getClaudeSdkStatus(): Promise<ClaudeSdkStatus>;
  /** Start (or join) the Claude Code support install; poll `getClaudeSdkStatus` for progress. */
  installClaudeSdk(): Promise<ClaudeSdkStatus>;
  completeSetup(): Promise<void>;
  listDirectory(path: string | null, opts?: { showHidden?: boolean }): Promise<FsListResponse>;
  createDirectory(input: FsCreateDirectoryRequest): Promise<FsCreateDirectoryResponse>;

  // Workbench (§12).
  getDiff(sessionId: string, scope: DiffScope): Promise<DiffResult>;
  restoreFiles(sessionId: string, req: RestoreFilesRequest): Promise<RestoreFilesResponse>;
  gitStatus(sessionId: string): Promise<GitStatusResponse>;
  gitCommits(sessionId: string, limit?: number): Promise<GitCommitsResponse>;
  gitCommit(sessionId: string, req: GitCommitRequest): Promise<GitCommitResponse>;
  gitPush(sessionId: string, req: GitPushRequest): Promise<GitPushResponse>;
  gitStashes(sessionId: string): Promise<GitStashList>;
  gitStash(sessionId: string, req: GitStashRequest): Promise<GitStashList>;
  listFiles(sessionId: string): Promise<SessionFileList>;
  readFile(sessionId: string, path: string): Promise<SessionFileContent>;
  /** Save an edited text file back to the session's worktree (the Files tab's Edit mode). */
  writeFile(sessionId: string, req: WriteSessionFileRequest): Promise<WriteSessionFileResponse>;
  searchMentions(sessionId: string, query: string): Promise<MentionCandidate[]>;
  /** The session's `/` commands and skills for the composer, sorted by name. */
  listSlashCommands(sessionId: string): Promise<SlashCommand[]>;
  /** `@` mention candidates from the project folder, for the New session draft. */
  searchProjectMentions(projectId: string, query: string): Promise<MentionCandidate[]>;
  /** The `/` commands and skills `provider` would load in the project (the New session draft). */
  listProjectSlashCommands(projectId: string, provider: string): Promise<SlashCommand[]>;
  /**
   * The project's checks a new session would freeze (§9 Project checks), for the draft, and
   * what is wrong with its `.codeden/project.json`.
   */
  listProjectChecks(projectId: string): Promise<ProjectChecksResponse>;
  /**
   * The policy decision before a chat code block runs in the bottom terminal: the same
   * classifier and read-only allowlist as the agent's shell commands. `allow` runs it,
   * `ask` needs the person's confirmation with `reason`, `deny` (read-only) refuses it.
   */
  checkTerminalRun(sessionId: string, command: string): Promise<TerminalRunCheckResponse>;
  /**
   * Apply an owner-edited starter snippet (§9, #103) to the project's `.codeden/project.json`.
   * Existing checks are replaced only when `replaceChecks` is set.
   */
  applyProjectTypeSnippet(
    projectId: string,
    snippet: string,
    replaceChecks?: boolean,
  ): Promise<ProjectChecksResponse>;
  /**
   * The project's dev server and setup commands from `.codeden/project.json` (§9), with the
   * folder's suggestion and the file's problems.
   */
  getProjectDevServer(projectId: string): Promise<ProjectDevServerResponse>;
  /** Save them; `expectedSha256` refuses a file changed since it was read. */
  saveProjectDevServer(
    projectId: string,
    request: UpdateProjectDevServerRequest,
  ): Promise<ProjectDevServerResponse>;
  openTerminal(opts: OpenTerminalOptions): TerminalChannel;
  /** The session browser: live viewer socket, tabs, navigation, dev servers (§12.2). */
  readonly browser: BrowserApi;
  /** URL for an artifact's bytes (screenshots, generated images, attachments). */
  artifactUrl(artifactId: string): string;
  /**
   * "Load image" on a remote image in Markdown (#341): an address on the server that fetches
   * exactly `url`, once. Ask again for each click; never build it from a URL in the page.
   */
  remoteImageUrl(url: string): Promise<string>;
  /** Compress a final message for read-aloud with the utility model (§11.3). */
  speechSummary(text: string): Promise<SpeechSummaryResponse>;

  // Agent configuration (§12.4), image generation (§12.5), cloud voice (§11.3).
  readonly agentConfig: AgentConfigApi;
  readonly images: ImagesApi;
  readonly voice: VoiceApi;

  // Orchestration (§8) and GitHub (§9).
  readonly orchestration: OrchestrationApi;
  readonly github: GithubApi;
}
