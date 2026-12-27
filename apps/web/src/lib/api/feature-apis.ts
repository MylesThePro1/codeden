import type {
  AgentConfigDeleteResponse,
  AgentConfigDiff,
  AgentConfigDiffRequest,
  AgentConfigFileContent,
  AgentConfigListQuery,
  AgentConfigListResponse,
  AgentConfigLocator,
  AgentConfigWriteRequest,
  AgentConfigWriteResponse,
  AgentSkillListResponse,
  AnySecretKey,
  AppTestRunRequest,
  AppTestRunResponse,
  AppTestRunsResponse,
  BrowserHistoryRequest,
  BrowserInput,
  BrowserNavigateResponse,
  BrowserOpenResponse,
  BrowserScreencastSettings,
  BrowserServerMessage,
  BrowserTabResponse,
  BrowserTabsResponse,
  BrowserViewportSize,
  CreateGithubIssueRequest,
  CreateProjectGroupRequest,
  CrossProjectChangePreview,
  CrossProjectChangeResult,
  DeleteGroupMemoryEntryResponse,
  DeleteProjectGroupResponse,
  DevServersResponse,
  GithubCommentResponse,
  GithubConnection,
  GithubIssue,
  GithubIssueDetails,
  GithubIssuesResponse,
  GithubListQuery,
  GithubPr,
  GithubPrDetails,
  GithubPrDiff,
  GithubPrsResponse,
  GithubSyncStatus,
  GroupMemoryEntriesResponse,
  GroupMemoryEntry,
  HookChangeRequest,
  HookListResponse,
  HookWriteResponse,
  ImageEnginesResponse,
  ImageTestRequest,
  ImageTestResponse,
  ImportTechDebtResponse,
  IncomeGoalProgress,
  KokoroModelId,
  LoadedAgentConfig,
  LocalSttStatus,
  LocalTtsRequest,
  LocalTtsStatus,
  McpServerDiffRequest,
  McpServerListResponse,
  McpServerTarget,
  McpServerTestRequest,
  McpServerTestResult,
  McpServerUpsertRequest,
  McpServerWriteResponse,
  MergePrRequest,
  MergePrResponse,
  Notice,
  Overview,
  ProjectGroup,
  ProjectGroupStatus,
  ProjectGroupsResponse,
  ProjectStatus,
  RoleMessageRequestInit,
  RoleMessageResponse,
  RouterCreateInput,
  RouterListResponse,
  RouterResponse,
  RouterTestResult,
  RouterUpdateInput,
  SecretsStatus,
  SendOnceBatch,
  SendOnceBatchesResponse,
  SendOncePart,
  SendOncePreview,
  SendOncePreviewPart,
  SendOnceResult,
  SendWorkQueueItemToPmRequest,
  SendWorkQueueItemToPmResponse,
  Session,
  SessionGithubResponse,
  SetIncomeGoalRequest,
  SetIssueStateRequest,
  SkillSwitchDiff,
  SkillSwitchRequest,
  SkillSwitchResponse,
  StageGroupMemoryRequest,
  StartFreshRoleResponse,
  StartWorkQueueFactoryItemRequest,
  StartWorkQueueFactoryItemResponse,
  SttQuery,
  SttResponse,
  TechDebtFinding,
  TechDebtView,
  TriageIssueRequest,
  TriageIssueResult,
  TtsRequest,
  UndoLocalChangeResponse,
  UpdateIncomeFigureRequest,
  UpdateProjectGroupRequest,
  UpdateTechDebtFindingRequest,
  UserInputInit,
  VoiceListResponse,
  WhisperModelId,
  WorkQueueQueryInit,
  WorkQueueResponse,
} from "@codeden/contracts";

/**
 * Feature APIs of the client that map one-to-one onto server routes: the session browser
 * (§12.2), agent configuration (§12.4), image generation (§12.5), cloud voice (§11.3) and
 * keychain secrets. Shapes are the contracts' own.
 */

// ------------------------------------------------------------------ session browser (§12.2)

export type BrowserConnection = "connecting" | "open" | "closed";

/** Options for the `/ws/browser` viewer socket. */
export interface BrowserChannelOptions extends BrowserScreencastSettings {
  /** Open the session's browser if it is not open yet. */
  open?: boolean;
  /**
   * This viewer is the desktop window, which shows native views itself (§17 Phase 2): opens
   * prefer native views and no frames come until `watch` (for a browser on the runner's
   * Chromium).
   */
  native?: boolean;
}

/** One live viewer of a session's browser (`/ws/browser`). */
export interface BrowserChannel {
  onMessage(listener: (msg: BrowserServerMessage) => void): () => void;
  onConnection(listener: (state: BrowserConnection) => void): () => void;
  /** Human input for the active tab (coordinates in displayed-frame space). */
  input(input: BrowserInput): void;
  watch(settings?: BrowserScreencastSettings): void;
  unwatch(): void;
  /** Open the session's browser now (optionally at `url`). */
  open(url?: string): void;
  /**
   * Report the size this viewer wants the page at; `claim` takes the viewport over from other
   * viewers. The latest size is re-sent after a reconnect.
   */
  viewport(size: BrowserViewportSize, claim?: boolean): void;
  /**
   * Answer page dialog `dialogId`: OK (`accept`) or Cancel; `promptText` is what a prompt
   * returns. Not queued while disconnected: false when it could not be sent.
   */
  dialog(dialogId: string, accept: boolean, promptText?: string): boolean;
  close(): void;
}

export interface BrowserApi {
  openChannel(sessionId: string, opts?: BrowserChannelOptions): BrowserChannel;
  /** `native`: the desktop window asks (prefer native views for a browser not open yet). */
  open(sessionId: string, url?: string, native?: boolean): Promise<BrowserOpenResponse>;
  close(sessionId: string): Promise<void>;
  tabs(sessionId: string): Promise<BrowserTabsResponse>;
  newTab(sessionId: string, url?: string): Promise<BrowserTabResponse>;
  closeTab(sessionId: string, tabId: string): Promise<void>;
  activateTab(sessionId: string, tabId: string): Promise<void>;
  navigate(sessionId: string, url: string, tabId?: string): Promise<BrowserNavigateResponse>;
  history(
    sessionId: string,
    action: BrowserHistoryRequest["action"],
    tabId?: string,
  ): Promise<{ url: string }>;
  viewport(sessionId: string, width: number, height: number): Promise<void>;
  openDevServer(sessionId: string, port: number, path?: string): Promise<BrowserTabResponse>;
  devServers(probe?: number[]): Promise<DevServersResponse>;
  /** Run a saved (or given) app test on the session's browser; steps and URL default to the project's. */
  runAppTest(sessionId: string, request?: AppTestRunRequest): Promise<AppTestRunResponse>;
  /** The session's recorded app test runs, newest first. */
  appTests(sessionId: string): Promise<AppTestRunsResponse>;
}

// ------------------------------------------------------------------ agent configuration (§12.4)

export interface AgentConfigApi {
  list(query: AgentConfigListQuery): Promise<AgentConfigListResponse>;
  read(locator: AgentConfigLocator): Promise<AgentConfigFileContent>;
  /** Create or overwrite; `create` refuses an existing file (409 `file_exists`). */
  write(
    req: AgentConfigWriteRequest,
    opts?: { create?: boolean },
  ): Promise<AgentConfigWriteResponse>;
  remove(
    locator: AgentConfigLocator,
    opts?: { folder?: boolean },
  ): Promise<AgentConfigDeleteResponse>;
  diff(req: AgentConfigDiffRequest): Promise<AgentConfigDiff>;
  listMcp(projectId: string | null): Promise<McpServerListResponse>;
  upsertMcp(req: McpServerUpsertRequest): Promise<McpServerWriteResponse>;
  removeMcp(target: McpServerTarget): Promise<McpServerWriteResponse>;
  /** Preview an upsert (with `spec`) or a removal (without). */
  diffMcp(req: McpServerDiffRequest): Promise<AgentConfigDiff>;
  /** Connect to a server (the saved one, or `spec` unsaved) and list its tools. */
  testMcp(req: McpServerTestRequest): Promise<McpServerTestResult>;
  /** Hooks in the settings files of providers that have them (user, plus the project's). */
  listHooks(projectId: string | null): Promise<HookListResponse>;
  /** Preview a hook change as a diff of its settings file. */
  diffHook(req: HookChangeRequest): Promise<AgentConfigDiff>;
  changeHook(req: HookChangeRequest): Promise<HookWriteResponse>;
  /** User skills, plus the project's, each with whether its provider's setting switches it off. */
  listSkills(projectId: string | null): Promise<AgentSkillListResponse>;
  /** Preview switching a skill on or off as a diff of the native file it writes. */
  diffSkillSwitch(req: SkillSwitchRequest): Promise<SkillSwitchDiff>;
  switchSkill(req: SkillSwitchRequest): Promise<SkillSwitchResponse>;
  /** What a session's provider loads from its working directory. */
  loaded(sessionId: string): Promise<LoadedAgentConfig>;
}

// ------------------------------------------------------------------ images, voice, secrets

export interface ImagesApi {
  engines(projectId?: string | null): Promise<ImageEnginesResponse>;
  test(req: ImageTestRequest): Promise<ImageTestResponse>;
}

export interface VoiceApi {
  /** ElevenLabs voices (409 `missing_api_key` without a key). */
  voices(): Promise<VoiceListResponse>;
  /** Spoken audio (`audio/mpeg`) from the server's ElevenLabs proxy. */
  tts(req: TtsRequest): Promise<Blob>;
  /**
   * Transcribe recorded audio with a cloud engine or local Whisper (WAV for local).
   * `context`: the text written before this clip, which local Whisper reads as a hint.
   */
  stt(audio: Blob, query: SttQuery, opts?: { context?: string }): Promise<SttResponse>;
  /** Local Whisper: runtime and model download status on the server. */
  localStatus(): Promise<LocalSttStatus>;
  /** Start (or join) downloading the runtime and a model. */
  downloadLocalModel(id: WhisperModelId): Promise<LocalSttStatus>;
  /** Cancel a model download or delete the downloaded model. */
  deleteLocalModel(id: WhisperModelId): Promise<LocalSttStatus>;
  /** Local Kokoro: runtime, model downloads and voices on the server. */
  localTtsStatus(): Promise<LocalTtsStatus>;
  /** Start (or join) downloading the runtime and a Kokoro model. */
  downloadLocalTtsModel(id: KokoroModelId): Promise<LocalTtsStatus>;
  /** Cancel a Kokoro download or delete the downloaded model. */
  deleteLocalTtsModel(id: KokoroModelId): Promise<LocalTtsStatus>;
  /**
   * Speech from Kokoro on the server's CPU: a stream of PCM frames (see `LocalTtsRequest`),
   * one per sentence as it is synthesised. Aborting `signal` stops the synthesis.
   */
  localTts(req: LocalTtsRequest, signal?: AbortSignal): Promise<Response>;
}

export interface SecretsApi {
  status(): Promise<SecretsStatus>;
  set(key: AnySecretKey, value: string): Promise<void>;
  remove(key: AnySecretKey): Promise<void>;
}

/**
 * `/api/routers`: the user's OpenAI-compatible routers. A key goes in (create/update) and is
 * never returned; `test` reads the router's model list again.
 */
export interface RoutersApi {
  list(): Promise<RouterListResponse>;
  create(input: RouterCreateInput): Promise<RouterResponse>;
  update(id: string, input: RouterUpdateInput): Promise<RouterResponse>;
  remove(id: string): Promise<void>;
  test(id: string): Promise<RouterTestResult>;
}

// ------------------------------------------------------------------ orchestration (§8)

export type OrchestrationRole = "orchestrator" | "pm";

/** `/api/orchestration/*`: the orchestrator and PM chats, digests and notices. */
export interface OrchestrationApi {
  /** Create the role session if it does not exist yet (the PM needs `projectId`). */
  ensure(role: OrchestrationRole, projectId: string | null): Promise<Session | null>;
  /**
   * Send to the orchestrator or a project's PM; creates the session on first use. `shown`: what the
   * person has open in the Den, which the orchestrator is told.
   */
  send(
    role: OrchestrationRole,
    projectId: string | null,
    input: UserInputInit,
    whenBusy?: "queue" | "steer" | "reject",
    shown?: Pick<RoleMessageRequestInit, "about" | "newProject">,
  ): Promise<RoleMessageResponse>;
  /**
   * "Start fresh": archive the role session `sessionId` (read-only, kept) and start a new one on
   * the provider and model the settings name. 409 while a turn runs or a question is open.
   */
  startFresh(
    role: OrchestrationRole,
    projectId: string | null,
    sessionId: string,
  ): Promise<StartFreshRoleResponse>;
  projectStatus(projectId: string): Promise<ProjectStatus>;
  overview(): Promise<Overview>;
  notices(query?: {
    projectId?: string;
    target?: OrchestrationRole;
    limit?: number;
  }): Promise<Notice[]>;
  /** Control page "Send once": split one instruction into a part per project. */
  previewSendOnce(text: string): Promise<SendOncePreview>;
  /** Save the edited parts of a preview before sending them. */
  updateSendOncePreview(previewId: string, parts: SendOncePreviewPart[]): Promise<SendOncePreview>;
  /** Send the edited parts: one tracked session per part, in its project. */
  sendOnce(previewId: string, parts: SendOncePart[]): Promise<SendOnceResult>;
  /** Sent batches, newest first, with their parts' live statuses. */
  sendOnceBatches(): Promise<SendOnceBatchesResponse>;
  /** One sent batch with its parts' live statuses, for following it until done. */
  sendOnceBatch(batchId: string): Promise<SendOnceBatch>;
  /** Control page income goal (#37): progress judged now; a missing/stale figure is unknown. */
  incomeGoal(): Promise<IncomeGoalProgress>;
  /** Set the goal amount, period and currency. Owner-only: no agent tool reaches this. */
  setIncomeGoal(req: SetIncomeGoalRequest): Promise<IncomeGoalProgress>;
  /** Paste the source's current value (or clear it with null), stamped by the server. */
  updateIncomeFigure(req: UpdateIncomeFigureRequest): Promise<IncomeGoalProgress>;
  /** Forget the pasted figure: progress goes back to unknown, never to zero. */
  clearIncomeFigure(): Promise<IncomeGoalProgress>;
  /** Forget the goal and its figure. */
  clearIncomeGoal(): Promise<IncomeGoalProgress>;
  /** Project groups (#34): the owner's organisation of related projects. */
  projectGroups(): Promise<ProjectGroupsResponse>;
  createProjectGroup(request: CreateProjectGroupRequest): Promise<ProjectGroup>;
  /** Rename, describe, share or change the skills of a group; only what is sent changes. */
  updateProjectGroup(groupId: string, patch: UpdateProjectGroupRequest): Promise<ProjectGroup>;
  deleteProjectGroup(groupId: string): Promise<DeleteProjectGroupResponse>;
  /** Shared memory entries of a group, every state, for the owner's review. */
  projectGroupMemory(groupId: string): Promise<GroupMemoryEntriesResponse>;
  /** Stage an entry as the user (no project source). */
  stageGroupMemory(groupId: string, request: StageGroupMemoryRequest): Promise<GroupMemoryEntry>;
  /** Edit a staged entry before deciding it. */
  updateGroupMemoryEntry(groupId: string, entryId: string, text: string): Promise<GroupMemoryEntry>;
  /** Share a staged entry with the group, or reject it. */
  decideGroupMemoryEntry(
    groupId: string,
    entryId: string,
    decision: "share" | "reject",
  ): Promise<GroupMemoryEntry>;
  deleteGroupMemoryEntry(groupId: string, entryId: string): Promise<DeleteGroupMemoryEntryResponse>;
  /** Add a project to a group; adding one already in it changes nothing. */
  addProjectToGroup(groupId: string, projectId: string): Promise<ProjectGroup>;
  /** Remove a project from a group; deletes no work, sessions or history in it. */
  removeProjectFromGroup(groupId: string, projectId: string): Promise<ProjectGroup>;
  /** The group's projects together, each with its status and needs-you count. */
  projectGroupStatus(groupId: string): Promise<ProjectGroupStatus>;
  /** Plan a cross-project change from a group: one brief in, one part per project out. */
  previewCrossProjectChange(groupId: string, brief: string): Promise<CrossProjectChangePreview>;
  /** Send the planned parts; each part is tracked like a Send once part until done. */
  sendCrossProjectChange(
    groupId: string,
    previewId: string,
    parts: SendOncePart[],
  ): Promise<CrossProjectChangeResult>;
}

// ------------------------------------------------------------------ GitHub (§9)

export type GithubState = GithubListQuery["state"];

/** `/api/github/connection`, `/api/github/work-queue`, `/api/projects/:id/github/*`, `/api/prs/:id`. */
export interface GithubApi {
  connection(): Promise<GithubConnection>;
  /** The all-projects work queue: one paged list of open issues, PRs and red CI. */
  workQueue(query?: WorkQueueQueryInit): Promise<WorkQueueResponse>;
  /** Hand one queue entry to its project's PM (once while pending; see the contract). */
  sendToPm(req: SendWorkQueueItemToPmRequest): Promise<SendWorkQueueItemToPmResponse>;
  /** Start factory work on one queue entry in a project whose factory runs. */
  startFactoryItem(
    req: StartWorkQueueFactoryItemRequest,
  ): Promise<StartWorkQueueFactoryItemResponse>;
  issues(projectId: string, state?: GithubState): Promise<GithubIssuesResponse>;
  prs(projectId: string, state?: GithubState): Promise<GithubPrsResponse>;
  /** One issue, fresh from GitHub, with its latest comments. */
  issue(projectId: string, number: number): Promise<GithubIssueDetails>;
  sync(projectId: string): Promise<GithubSyncStatus>;
  /** Open an issue in the project's repository, as the user (§9). */
  createIssue(
    projectId: string,
    req: Pick<CreateGithubIssueRequest, "title"> & Partial<CreateGithubIssueRequest>,
  ): Promise<GithubIssue>;
  /** Comment on an issue or pull request, as the user. */
  comment(projectId: string, number: number, body: string): Promise<GithubCommentResponse>;
  /** Close or reopen an issue that CodeDen keeps itself (§9, Local projects). */
  setIssueState(projectId: string, number: number, req: SetIssueStateRequest): Promise<GithubIssue>;
  /** Close a pull request that CodeDen keeps itself, without merging it. */
  closePr(prId: string): Promise<GithubPr>;
  /** Undo a merged pull request that CodeDen keeps itself, with a commit of its own. */
  undo(prId: string): Promise<UndoLocalChangeResponse>;
  /** `prId` is `<projectId>:<number>` (`githubPrId`). */
  pr(prId: string): Promise<GithubPrDetails>;
  /** Every changed file of a PR with its patch, at the PR's current head. */
  prDiff(prId: string): Promise<GithubPrDiff>;
  merge(prId: string, req?: Partial<MergePrRequest>): Promise<MergePrResponse>;
  session(sessionId: string): Promise<SessionGithubResponse>;
  triage(
    projectId: string,
    number: number,
    req: Pick<TriageIssueRequest, "decision"> & Partial<TriageIssueRequest>,
  ): Promise<TriageIssueResult>;
  /** The project's tech debt view: GitHub signals plus the imported finding ledger (#201). */
  techDebt(projectId: string): Promise<TechDebtView>;
  /** Import one synced issue's checklist; a second import adds nothing. */
  importTechDebt(projectId: string, issueNumber: number): Promise<ImportTechDebtResponse>;
  /** Mark a finding fixed, dismissed or open again. */
  setTechDebtFindingState(
    projectId: string,
    req: UpdateTechDebtFindingRequest,
  ): Promise<TechDebtFinding>;
}
