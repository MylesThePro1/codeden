import {
  AndroidToolchainResponse,
  AnswerInboxResponse,
  ArchivedSessionsPage,
  AttachmentUpload,
  BoxAccountResult,
  ClaudeSdkStatus,
  CliUpdateStatus,
  CompactSessionResponse,
  CreateProjectResponse,
  DailyControlSummary,
  DelegateChild,
  DenResumeResult,
  DenSnapshot,
  DenStopResult,
  DiffResult,
  DisconnectGithubResponse,
  DismissInboxResponse,
  ExecutionBackendsResponse,
  ForkSessionResponse,
  FsCreateDirectoryResponse,
  FsListResponse,
  GameToolchainResponse,
  GitCommitResponse,
  GitPushResponse,
  GitStatusResponse,
  GpuProbe,
  HandoffSessionResponse,
  HideProviderHistoryResponse,
  InboxItem,
  IosToolchainResponse,
  LinuxToolchainResponse,
  ListDecisionsResponse,
  LoginCommandResponse,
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
  RemoteImageGrant,
  ReorderProjectsResponse,
  RestoreFilesResponse,
  RestoreInboxResponse,
  RetryInboxResponse,
  ReviewSessionResponse,
  RewindPreviewResponse,
  RewindSessionResponse,
  remoteImagePath,
  type SendMessageRequestInit,
  Session,
  SessionDetail,
  SessionFileContent,
  SessionFileList,
  SessionLoopResponse,
  SessionSnapshot,
  SessionTranscriptExport,
  Settings,
  SetupStatus,
  SlashCommandList,
  Snapshot,
  SpeechSummaryResponse,
  StartSessionResponse,
  StorageCancelResult,
  StorageReport,
  SystemUsage,
  TerminalRunCheckResponse,
  ToolOutputResponse,
  TranscriptSearchResponse,
  UpdateStatus,
  WorkspaceResult,
  WorktreeCleanupReport,
} from "@codeden/contracts";
import { httpAutomationsApi } from "./automations-api";
import { httpChatBridgeApi } from "./chat-bridge-api";
import type { CodeDenClient, SendMode } from "./client";
import { httpFactoryApi } from "./factory-api";
import { createFetcher } from "./http";
import {
  httpAgentConfigApi,
  httpBrowserApi,
  httpImagesApi,
  httpRoutersApi,
  httpSecretsApi,
  httpVoiceApi,
} from "./http-features";
import { httpGithubApi, httpOrchestrationApi, httpSessionConflictApi } from "./http-orchestration";
import { httpAuthApi, httpNetworkApi } from "./network-api";
import { httpQueueApi } from "./queue-api";
import { RealtimeSocket } from "./realtime-socket";
import { openTerminalSocket } from "./terminal-channel";
import { httpTutorialApi } from "./tutorial-api";
import type { MentionCandidate } from "./types";
import { httpUpdatesApi } from "./updates-api";

const whenBusy: Record<SendMode, SendMessageRequestInit["whenBusy"]> = {
  send: "queue",
  queue: "queue",
  steer: "steer",
};

export interface HttpClientOptions {
  /**
   * Called when the server answers 401 (missing or expired cookie), with the server's code:
   * `sign_in_required` for a remote device that has to sign in with the password.
   */
  onUnauthorized?: (code: string) => void;
}

/**
 * Real client: fetch + WebSocket against the CodeDen server's `/api`, `/ws` and `/ws/pty`.
 * Request and response shapes come from `@codeden/contracts`; responses are validated.
 */
export function createHttpClient(origin: string, opts: HttpClientOptions = {}): CodeDenClient {
  const http = createFetcher(origin, opts.onUnauthorized ?? (() => {}));
  const { get, post, call } = http;
  const wsBase = origin.replace(/^http/, "ws");
  const socket = new RealtimeSocket(`${wsBase}/ws`);
  const enc = encodeURIComponent;
  // File lists for `@` mentions, by URL, reused for 30 seconds while the user types.
  const fileCache = new Map<string, { at: number; list: SessionFileList }>();
  const mentionsFrom = async (path: string, query: string) => {
    const cached = fileCache.get(path);
    const list =
      cached && Date.now() - cached.at < 30_000
        ? cached.list
        : await get(path, (v) => SessionFileList.parse(v));
    fileCache.set(path, { at: cached?.list === list ? cached.at : Date.now(), list });
    return rankMentions(list, query);
  };

  return {
    kind: "http",
    getSnapshot: () => get("/snapshot", (v) => Snapshot.parse(v)),
    getSessionSnapshot: (id, query = {}) => {
      const params = new URLSearchParams();
      if (query.turns !== undefined) params.set("turns", String(query.turns));
      if (query.before) params.set("before", query.before);
      if (query.item) params.set("item", query.item);
      const qs = params.size ? `?${params}` : "";
      return get(`/sessions/${enc(id)}/snapshot${qs}`, (v) => SessionSnapshot.parse(v));
    },
    getDen: () => get("/den", (v) => DenSnapshot.parse(v)),
    stopDen: (mode, projectId) =>
      post("/den/stop", { mode, projectId }, (v) => DenStopResult.parse(v)),
    resumeDen: (projectId) => post("/den/resume", { projectId }, (v) => DenResumeResult.parse(v)),
    subscribe: (fromSeq, onMessage) => socket.subscribe(fromSeq, onMessage),
    watchSession: (id, fromSeq, onMessage) => socket.watch(id, fromSeq, onMessage),
    onConnectionChange: (listener) => socket.onState(listener),

    getSessionDetail: (id) => get(`/sessions/${enc(id)}`, (v) => SessionDetail.parse(v)),
    getSessions: (ids) =>
      get(`/sessions?${new URLSearchParams({ ids: ids.join(",") })}`, (v) =>
        Session.array().parse(v),
      ),
    getDelegateChildren: (id) =>
      get(`/sessions/${enc(id)}/delegates`, (v) => DelegateChild.array().parse(v)),
    listArchivedSessions: (projectId, { cursor, limit } = {}) => {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", cursor);
      if (limit) params.set("limit", String(limit));
      const qs = params.size ? `?${params}` : "";
      return get(`/projects/${enc(projectId)}/sessions/archived${qs}`, (v) =>
        ArchivedSessionsPage.parse(v),
      );
    },
    getToolOutput: (id, itemId) =>
      get(`/sessions/${enc(id)}/items/${enc(itemId)}/output`, (v) => ToolOutputResponse.parse(v)),
    async sendMessage(id, input, mode) {
      const body: SendMessageRequestInit = { input, whenBusy: whenBusy[mode] };
      await post(`/sessions/${enc(id)}/messages`, body);
    },
    async uploadAttachment(file) {
      const query = new URLSearchParams({ name: file.name || "attachment" });
      if (file.type) query.set("mediaType", file.type);
      const res = await http.raw("POST", `/artifacts/uploads?${query}`, {
        body: file,
        contentType: "application/octet-stream",
      });
      return AttachmentUpload.parse(await res.json());
    },
    async interrupt(id) {
      await post(`/sessions/${enc(id)}/interrupt`);
    },
    getLoop: (id) => get(`/sessions/${enc(id)}/loop`, (v) => SessionLoopResponse.parse(v).loop),
    async startLoop(id, request) {
      await call("PUT", `/sessions/${enc(id)}/loop`, request, (v) => SessionLoopResponse.parse(v));
    },
    async stopLoop(id) {
      await call("DELETE", `/sessions/${enc(id)}/loop`);
    },
    compactSession: (id) =>
      post(`/sessions/${enc(id)}/compact`, {}, (v) => CompactSessionResponse.parse(v)),
    checkTerminalRun: (id, command) =>
      post(`/sessions/${enc(id)}/terminal/check`, { command }, (v) =>
        TerminalRunCheckResponse.parse(v),
      ),
    rewindSession: (id, req) =>
      post(`/sessions/${enc(id)}/rewind`, req, (v) => RewindSessionResponse.parse(v)),
    rewindPreview: (id, turnId) =>
      get(`/sessions/${enc(id)}/rewind-preview?turnId=${enc(turnId)}`, (v) =>
        RewindPreviewResponse.parse(v),
      ),
    limitedAction: (id, action) =>
      post(`/sessions/${enc(id)}/limited`, { action }, (v) => Session.parse(v)),
    async respond(id, requestId, response) {
      await post(`/sessions/${enc(id)}/respond`, { requestId, response });
    },
    // A 409 conflict is persisted by the server (`conflictId`) and listed by `listConflicts`.
    startSession: (input) => fetchStart(origin, input),
    async stopSession(id) {
      await post(`/sessions/${enc(id)}/stop`);
    },
    forkSession: (id, req) =>
      post(`/sessions/${enc(id)}/fork`, req ?? {}, (v) => ForkSessionResponse.parse(v)),
    handoffSession: (id, req) =>
      post(`/sessions/${enc(id)}/handoff`, req, (v) => HandoffSessionResponse.parse(v)),
    reviewSession: (id, req) =>
      post(`/sessions/${enc(id)}/review`, req, (v) => ReviewSessionResponse.parse(v)),
    exportSession: (id) =>
      get(`/sessions/${enc(id)}/export`, (v) => SessionTranscriptExport.parse(v)),
    queue: httpQueueApi(http),
    searchTranscripts: ({
      q,
      projectId,
      sessionId,
      role,
      kinds,
      toolKinds,
      from,
      to,
      includeArchived,
      cursor,
      limit,
    }) => {
      const params = new URLSearchParams({ q });
      if (projectId) params.set("projectId", projectId);
      if (sessionId) params.set("sessionId", sessionId);
      if (role) params.set("role", role);
      if (kinds?.length) params.set("kinds", kinds.join(","));
      if (toolKinds?.length) params.set("toolKinds", toolKinds.join(","));
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      if (includeArchived === false) params.set("includeArchived", "false");
      if (cursor) params.set("cursor", cursor);
      if (limit) params.set("limit", String(limit));
      return get(`/search/transcripts?${params}`, (v) => TranscriptSearchResponse.parse(v));
    },

    ...httpSessionConflictApi(http),
    resolveInbox: (id, resolution) =>
      post(`/inbox/${enc(id)}/resolve`, resolution, (v) => InboxItem.parse(v)),
    retryInbox: (id) =>
      post(`/inbox/${enc(id)}/retry`, undefined, (v) => RetryInboxResponse.parse(v).item),
    dismissInbox: (ids, opts = {}) =>
      post("/inbox/dismiss", { ids, picked: opts.picked ?? false }, (v) =>
        DismissInboxResponse.parse(v),
      ),
    restoreInbox: (ids) => post("/inbox/restore", { ids }, (v) => RestoreInboxResponse.parse(v)),
    answerInbox: (answers) =>
      post("/inbox/answers", { answers }, (v) => AnswerInboxResponse.parse(v)),

    createProject: (input) => post("/projects", input, (v) => CreateProjectResponse.parse(v)),
    updateProject: (id, patch) =>
      call("PATCH", `/projects/${enc(id)}`, patch, (v) => Project.parse(v)),
    storage: () => get("/execution/storage", (v) => StorageReport.parse(v)),
    measureStorage: () =>
      post("/execution/storage/measure", undefined, (v) => StorageReport.parse(v)),
    cancelStorageMeasure: () =>
      post("/execution/storage/cancel", undefined, (v) => StorageCancelResult.parse(v)),
    boxAccount: (input) => post("/execution/account", input, (v) => BoxAccountResult.parse(v)),
    workspaceAction: (input) => post("/execution/storage", input, (v) => WorkspaceResult.parse(v)),
    moveWorkspaces: () =>
      post("/execution/storage/move-workspaces", undefined, (v) => WorkspaceResult.parse(v)),
    cleanupWorktrees: () =>
      post("/execution/storage/cleanup", undefined, (v) => WorktreeCleanupReport.parse(v)),
    executionBackends: ({ projectId, refresh } = {}) => {
      const params = new URLSearchParams();
      if (projectId) params.set("projectId", projectId);
      if (refresh) params.set("refresh", "true");
      return get(`/execution/backends?${params}`, (v) => ExecutionBackendsResponse.parse(v));
    },
    reorderProjects: (projectIds) =>
      call("PUT", "/projects/order", { projectIds }, (v) => ReorderProjectsResponse.parse(v)).then(
        (r) => r.projects,
      ),
    refreshProject: (id) =>
      post(`/projects/${enc(id)}/refresh`, {}, (v) => RefreshProjectResponse.parse(v)),
    disconnectGithub: (id) =>
      post(`/projects/${enc(id)}/disconnect-github`, {}, (v) => DisconnectGithubResponse.parse(v)),
    async archiveProject(id) {
      await call("DELETE", `/projects/${enc(id)}`);
    },
    async deleteProjectFolder(id, confirmation) {
      await post(`/projects/${enc(id)}/delete-folder`, { confirmation });
    },
    automations: httpAutomationsApi(http),
    factory: httpFactoryApi(http),
    dailyControlSummary: () => get("/control/daily-summary", (v) => DailyControlSummary.parse(v)),
    listDecisions: (projectId) =>
      get(
        `/control/decisions${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
        (v) => ListDecisionsResponse.parse(v),
      ),
    recordDecision: (req) =>
      post("/control/decisions", RecordDecisionRequest.parse(req), (v) =>
        RecordDecisionResponse.parse(v),
      ),
    tutorial: httpTutorialApi(http),

    updateSettings: (patch) => call("PATCH", "/settings", patch, (v) => Settings.parse(v)),
    secrets: httpSecretsApi(http),
    routers: httpRoutersApi(http),
    network: httpNetworkApi(http),
    chatBridge: httpChatBridgeApi(http),
    auth: httpAuthApi(origin),

    getSetupStatus: (o) =>
      get(`/setup/status${o?.refresh ? "?refresh=1" : ""}`, (v) => SetupStatus.parse(v)),
    getMinecraftToolchain: (o) => {
      const params = new URLSearchParams();
      if (o?.projectId) params.set("projectId", o.projectId);
      if (o?.refresh) params.set("refresh", "1");
      const qs = params.size ? `?${params}` : "";
      return get(`/toolchain/minecraft${qs}`, (v) => MinecraftToolchainResponse.parse(v));
    },
    getLinuxToolchain: (o) => {
      const params = new URLSearchParams();
      if (o?.projectId) params.set("projectId", o.projectId);
      if (o?.refresh) params.set("refresh", "1");
      const qs = params.size ? `?${params}` : "";
      return get(`/toolchain/linux${qs}`, (v) => LinuxToolchainResponse.parse(v));
    },
    getIosToolchain: (o) =>
      get(`/toolchain/ios${o?.refresh ? "?refresh=1" : ""}`, (v) => IosToolchainResponse.parse(v)),
    getAndroidToolchain: (o) => {
      const params = new URLSearchParams();
      if (o?.projectId) params.set("projectId", o.projectId);
      if (o?.refresh) params.set("refresh", "1");
      const qs = params.size ? `?${params}` : "";
      return get(`/toolchain/android${qs}`, (v) => AndroidToolchainResponse.parse(v));
    },
    getGameToolchain: (o) => {
      const params = new URLSearchParams();
      if (o?.projectId) params.set("projectId", o.projectId);
      if (o?.refresh) params.set("refresh", "1");
      const qs = params.size ? `?${params}` : "";
      return get(`/toolchain/game${qs}`, (v) => GameToolchainResponse.parse(v));
    },
    getCliUpdates: (refresh) =>
      get(`/setup/cli-updates${refresh ? "?refresh=1" : ""}`, (v) => CliUpdateStatus.parse(v)),
    installCliUpdate: (request) =>
      post("/setup/cli-updates", request, (v) => CliUpdateStatus.parse(v)),
    loginCommand: (tool) => post(`/setup/login/${tool}`, {}, (v) => LoginCommandResponse.parse(v)),
    refreshModels: (providerId) =>
      post(`/providers/${encodeURIComponent(providerId)}/refresh-models`, {}, (v) =>
        RefreshModelsResponse.parse(v),
      ),
    projectModels: (providerId, projectId, o) =>
      get(
        `/providers/${encodeURIComponent(providerId)}/models?${new URLSearchParams({
          projectId,
          ...(o?.refresh ? { refresh: "1" } : {}),
        })}`,
        (v) => ProjectModelsResponse.parse(v),
      ),
    getProviderHistory: (providerId) =>
      get(`/providers/${encodeURIComponent(providerId)}/history`, (v) =>
        ProviderHistoryResponse.parse(v),
      ),
    hideProviderHistory: (providerId) =>
      post(`/providers/${encodeURIComponent(providerId)}/history/hide`, { confirm: true }, (v) =>
        HideProviderHistoryResponse.parse(v),
      ),
    getClaudeSdkStatus: () => get("/setup/claude-sdk", (v) => ClaudeSdkStatus.parse(v)),
    installClaudeSdk: () => post("/setup/claude-sdk/install", {}, (v) => ClaudeSdkStatus.parse(v)),
    getUpdates: (o) =>
      get(`/updates${o?.refresh ? "?refresh=1" : ""}`, (v) => UpdateStatus.parse(v)),
    updates: httpUpdatesApi(http, origin),
    getSystemUsage: () => get("/system/usage", (v) => SystemUsage.parse(v)),
    getGpu: (o) => get(`/system/gpu${o?.refresh ? "?refresh=1" : ""}`, (v) => GpuProbe.parse(v)),
    async completeSetup() {
      await post("/setup/complete");
    },
    listDirectory(path, o) {
      const params = new URLSearchParams();
      if (path) params.set("path", path);
      if (o?.showHidden) params.set("showHidden", "1");
      const qs = params.size ? `?${params}` : "";
      return get(`/fs/list${qs}`, (v) => FsListResponse.parse(v));
    },
    createDirectory: (input) => post("/fs/mkdir", input, (v) => FsCreateDirectoryResponse.parse(v)),

    getDiff: (id, scope) => post(`/sessions/${enc(id)}/diff`, scope, (v) => DiffResult.parse(v)),
    restoreFiles: (id, req) =>
      post(`/sessions/${enc(id)}/restore`, req, (v) => RestoreFilesResponse.parse(v)),
    gitStatus: (id) => get(`/sessions/${enc(id)}/git/status`, (v) => GitStatusResponse.parse(v)),
    gitCommit: (id, req) =>
      post(`/sessions/${enc(id)}/git/commit`, req, (v) => GitCommitResponse.parse(v)),
    gitPush: (id, req) =>
      post(`/sessions/${enc(id)}/git/push`, req, (v) => GitPushResponse.parse(v)),
    listFiles: (id) => get(`/sessions/${enc(id)}/files`, (v) => SessionFileList.parse(v)),
    readFile: (id, path) =>
      get(`/sessions/${enc(id)}/files/content?path=${enc(path)}`, (v) =>
        SessionFileContent.parse(v),
      ),
    searchMentions: (id, query) => mentionsFrom(`/sessions/${enc(id)}/files`, query),
    listSlashCommands: (id) =>
      get(`/sessions/${enc(id)}/commands`, (v) => SlashCommandList.parse(v)),
    searchProjectMentions: (id, query) => mentionsFrom(`/projects/${enc(id)}/files`, query),
    listProjectSlashCommands: (id, provider) =>
      get(`/projects/${enc(id)}/commands?provider=${enc(provider)}`, (v) =>
        SlashCommandList.parse(v),
      ),
    listProjectChecks: (id) =>
      get(`/projects/${enc(id)}/checks`, (v) => ProjectChecksResponse.parse(v)),
    applyProjectTypeSnippet: (id, snippet, replaceChecks) =>
      post(
        `/projects/${enc(id)}/project-type/apply`,
        { snippet, replaceChecks: replaceChecks ?? false },
        (v) => ProjectChecksResponse.parse(v),
      ),
    getProjectDevServer: (id) =>
      get(`/projects/${enc(id)}/dev-server`, (v) => ProjectDevServerResponse.parse(v)),
    saveProjectDevServer: (id, request) =>
      call("PUT", `/projects/${enc(id)}/dev-server`, request, (v) =>
        ProjectDevServerResponse.parse(v),
      ),
    openTerminal: (o) => openTerminalSocket(wsBase, o),
    artifactUrl: (id) => `${origin}/api/artifacts/${enc(id)}`,
    remoteImageUrl: async (url) => {
      const grant = await post("/remote-image", { url }, (v) => RemoteImageGrant.parse(v));
      return `${origin}${remoteImagePath(grant.id)}`;
    },
    speechSummary: (text) =>
      post("/utility/speech-summary", { text }, (v) => SpeechSummaryResponse.parse(v)),

    browser: httpBrowserApi(http, wsBase),
    agentConfig: httpAgentConfigApi(http),
    images: httpImagesApi(http),
    voice: httpVoiceApi(http),
    orchestration: httpOrchestrationApi(http),
    github: httpGithubApi(http),
  };
}

/** `@` mention candidates: paths containing the query, shortest first. */
export function rankMentions(list: SessionFileList, query: string): MentionCandidate[] {
  const q = query.toLowerCase();
  return list.entries
    .filter((e) => e.path.toLowerCase().includes(q))
    .sort((a, b) => a.path.length - b.path.length)
    .slice(0, 8)
    .map((e) => ({ path: e.path, kind: e.kind }));
}

/** A file match for the quick-open finder: path, kind and where the query starts in the path. */
export interface FileMatch {
  path: string;
  kind: "file" | "dir";
  /** Index in `path` where the query starts (a prefix match starts at 0). */
  at: number;
}

export interface FileRank {
  matches: FileMatch[];
  /** Whether the list holds more matches than the cap. */
  hasMore: boolean;
}

/** True when `needle` reads in order inside `haystack`. */
function isSubsequence(haystack: string, needle: string): boolean {
  let i = 0;
  for (const ch of haystack) {
    if (ch === needle[i]) i++;
    if (i === needle.length) return true;
  }
  return false;
}

/**
 * The first match span of `query` in `path`: the substring if there is one, else the span of
 * the earliest subsequence match. Null when the query matches neither.
 */
export function fileMatchSpan(path: string, query: string): { start: number; end: number } | null {
  const q = query.toLowerCase();
  const lower = path.toLowerCase();
  const at = lower.indexOf(q);
  if (at !== -1) return { start: at, end: at + q.length };
  for (let s = 0; s < lower.length; s++) {
    if (!isSubsequence(lower.slice(s), q)) continue;
    // The end is after the query's last matched character.
    let end = s;
    let cursor = s;
    for (const ch of q) {
      cursor = lower.indexOf(ch, cursor);
      if (cursor === -1) break;
      end = cursor + 1;
      cursor++;
    }
    return { start: s, end };
  }
  return null;
}

/**
 * Rank the file list for the quick-open finder: a file matches when the query is a
 * case-insensitive substring or subsequence of its path. Prefix matches come first, then
 * earlier match position, then shorter paths. The result is capped at `limit`.
 */
export function rankFiles(list: SessionFileList, query: string, limit = 20): FileRank {
  const q = query.toLowerCase();
  if (!q) return { matches: [], hasMore: false };
  const matched = list.entries
    .filter((e) => e.kind === "file")
    .flatMap((e) => {
      const span = fileMatchSpan(e.path, q);
      return span ? [{ path: e.path, kind: e.kind, at: span.start }] : [];
    })
    .sort((a, b) => a.at - b.at || a.path.length - b.path.length);
  return { matches: matched.slice(0, limit), hasMore: matched.length > limit };
}

/** `POST /api/sessions` answers 409 for a conflict; that body is a result, not an error. */
async function fetchStart(origin: string, input: unknown): Promise<StartSessionResponse> {
  const res = await fetch(`${origin}/api/sessions`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(input),
  });
  const json: unknown = await res.json().catch(() => null);
  const parsed = StartSessionResponse.safeParse(json);
  if (parsed.success) return parsed.data;
  const message =
    (json as { error?: { message?: string } } | null)?.error?.message ??
    `Couldn't start the session (${res.status})`;
  throw new Error(message);
}
