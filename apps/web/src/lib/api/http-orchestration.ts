import {
  ArchiveSessionResponse,
  ConflictRecord,
  CrossProjectChangePreview,
  CrossProjectChangeResult,
  DeleteGroupMemoryEntryResponse,
  DeleteProjectGroupResponse,
  GithubCommentResponse,
  GithubConnection,
  GithubIssue,
  GithubIssueDetails,
  GithubIssuesResponse,
  GithubPr,
  GithubPrDetails,
  GithubPrDiff,
  GithubPrsResponse,
  GithubSyncStatus,
  GroupMemoryEntriesResponse,
  GroupMemoryEntry,
  ImportTechDebtResponse,
  IncomeGoalProgress,
  MergePrResponse,
  Notice,
  Overview,
  ProjectGroup,
  ProjectGroupStatus,
  ProjectGroupsResponse,
  ProjectStatus,
  ResolveConflictResponse,
  RoleMessageResponse,
  RoleSessionResponse,
  SendOnceBatch,
  SendOnceBatchesResponse,
  SendOncePreview,
  SendOnceResult,
  SendWorkQueueItemToPmResponse,
  Session,
  SessionGithubResponse,
  StartFreshRoleResponse,
  StartWorkQueueFactoryItemResponse,
  TechDebtFinding,
  TechDebtView,
  TriageIssueResult,
  UndoLocalChangeResponse,
  WorkQueueResponse,
} from "@codeden/contracts";
import type { CodeDenClient } from "./client";
import type { GithubApi, OrchestrationApi, OrchestrationRole } from "./feature-apis";
import type { Fetcher } from "./http";
import { qs } from "./http-features";

const enc = encodeURIComponent;

const rolePath = (role: OrchestrationRole, projectId: string | null) =>
  role === "orchestrator"
    ? "/orchestration/orchestrator"
    : `/orchestration/projects/${enc(projectId ?? "")}/pm`;

/** `/api/orchestration/*`: role sessions, messages, digests and notices (§8). */
export function httpOrchestrationApi(http: Fetcher): OrchestrationApi {
  const { get, post } = http;
  return {
    ensure: (role, projectId) =>
      post(rolePath(role, projectId), {}, (v) => RoleSessionResponse.parse(v).session),
    send: (role, projectId, input, whenBusy = "queue", shown) =>
      post(`${rolePath(role, projectId)}/messages`, { input, whenBusy, ...shown }, (v) =>
        RoleMessageResponse.parse(v),
      ),
    startFresh: (role, projectId, sessionId) =>
      post(`${rolePath(role, projectId)}/start-fresh`, { sessionId }, (v) =>
        StartFreshRoleResponse.parse(v),
      ),
    projectStatus: (id) =>
      get(`/orchestration/projects/${enc(id)}/status`, (v) => ProjectStatus.parse(v)),
    overview: () => get("/orchestration/overview", (v) => Overview.parse(v)),
    notices: (q = {}) => get(`/orchestration/notices${qs(q)}`, (v) => Notice.array().parse(v)),
    previewSendOnce: (text) =>
      post("/orchestration/orchestrator/preview-send-once", { text }, (v) =>
        SendOncePreview.parse(v),
      ),
    updateSendOncePreview: (previewId, parts) =>
      http.call(
        "PATCH",
        `/orchestration/orchestrator/preview-send-once/${enc(previewId)}`,
        { parts },
        (v) => SendOncePreview.parse(v),
      ),
    sendOnce: (previewId, parts) =>
      post("/orchestration/orchestrator/send-once", { previewId, parts }, (v) =>
        SendOnceResult.parse(v),
      ),
    sendOnceBatches: () =>
      get("/orchestration/orchestrator/send-once", (v) => SendOnceBatchesResponse.parse(v)),
    sendOnceBatch: (batchId) =>
      get(`/orchestration/orchestrator/send-once/${enc(batchId)}`, (v) => SendOnceBatch.parse(v)),
    incomeGoal: () =>
      get("/orchestration/orchestrator/income-goal", (v) => IncomeGoalProgress.parse(v)),
    setIncomeGoal: (req) =>
      http.call("PUT", "/orchestration/orchestrator/income-goal", req, (v) =>
        IncomeGoalProgress.parse(v),
      ),
    updateIncomeFigure: (req) =>
      post("/orchestration/orchestrator/income-goal/figure", req, (v) =>
        IncomeGoalProgress.parse(v),
      ),
    clearIncomeFigure: () =>
      http.call("DELETE", "/orchestration/orchestrator/income-goal/figure", undefined, (v) =>
        IncomeGoalProgress.parse(v),
      ),
    clearIncomeGoal: () =>
      http.call("DELETE", "/orchestration/orchestrator/income-goal", undefined, (v) =>
        IncomeGoalProgress.parse(v),
      ),
    projectGroups: () =>
      get("/orchestration/project-groups", (v) => ProjectGroupsResponse.parse(v)),
    createProjectGroup: (request) =>
      post("/orchestration/project-groups", request, (v) => ProjectGroup.parse(v)),
    updateProjectGroup: (groupId, patch) =>
      http.call("PATCH", `/orchestration/project-groups/${enc(groupId)}`, patch, (v) =>
        ProjectGroup.parse(v),
      ),
    deleteProjectGroup: (groupId) =>
      http.call("DELETE", `/orchestration/project-groups/${enc(groupId)}`, undefined, (v) =>
        DeleteProjectGroupResponse.parse(v),
      ),
    addProjectToGroup: (groupId, projectId) =>
      post(`/orchestration/project-groups/${enc(groupId)}/projects`, { projectId }, (v) =>
        ProjectGroup.parse(v),
      ),
    removeProjectFromGroup: (groupId, projectId) =>
      http.call(
        "DELETE",
        `/orchestration/project-groups/${enc(groupId)}/projects/${enc(projectId)}`,
        undefined,
        (v) => ProjectGroup.parse(v),
      ),
    projectGroupStatus: (groupId) =>
      get(`/orchestration/project-groups/${enc(groupId)}/status`, (v) =>
        ProjectGroupStatus.parse(v),
      ),
    projectGroupMemory: (groupId) =>
      get(`/orchestration/project-groups/${enc(groupId)}/memory`, (v) =>
        GroupMemoryEntriesResponse.parse(v),
      ),
    stageGroupMemory: (groupId, request) =>
      post(`/orchestration/project-groups/${enc(groupId)}/memory`, request, (v) =>
        GroupMemoryEntry.parse(v),
      ),
    updateGroupMemoryEntry: (groupId, entryId, text) =>
      http.call(
        "PATCH",
        `/orchestration/project-groups/${enc(groupId)}/memory/${enc(entryId)}`,
        { text },
        (v) => GroupMemoryEntry.parse(v),
      ),
    decideGroupMemoryEntry: (groupId, entryId, decision) =>
      post(
        `/orchestration/project-groups/${enc(groupId)}/memory/${enc(entryId)}/decide`,
        { decision },
        (v) => GroupMemoryEntry.parse(v),
      ),
    deleteGroupMemoryEntry: (groupId, entryId) =>
      http.call(
        "DELETE",
        `/orchestration/project-groups/${enc(groupId)}/memory/${enc(entryId)}`,
        undefined,
        (v) => DeleteGroupMemoryEntryResponse.parse(v),
      ),
    previewCrossProjectChange: (groupId, brief) =>
      post(
        `/orchestration/project-groups/${enc(groupId)}/cross-project-change/preview`,
        { brief },
        (v) => CrossProjectChangePreview.parse(v),
      ),
    sendCrossProjectChange: (groupId, previewId, parts) =>
      post(
        `/orchestration/project-groups/${enc(groupId)}/cross-project-change`,
        { previewId, parts },
        (v) => CrossProjectChangeResult.parse(v),
      ),
  };
}

/** `/api/github/connection`, `/api/projects/:id/github/*`, `/api/prs/:id` (§9). */
export function httpGithubApi(http: Fetcher): GithubApi {
  const { get, post } = http;
  const project = (id: string) => `/projects/${enc(id)}/github`;
  return {
    connection: () => get("/github/connection", (v) => GithubConnection.parse(v)),
    workQueue: (q = {}) =>
      get(
        `/github/work-queue${qs({ kind: q.kind, projectId: q.projectId, label: q.label, olderThanDays: typeof q.olderThanDays === "number" ? q.olderThanDays : undefined, cursor: q.cursor, limit: typeof q.limit === "number" ? q.limit : undefined })}`,
        (v) => WorkQueueResponse.parse(v),
      ),
    sendToPm: (req) =>
      post(`/github/work-queue/send-to-pm`, req, (v) => SendWorkQueueItemToPmResponse.parse(v)),
    startFactoryItem: (req) =>
      post(`/github/work-queue/start-factory-item`, req, (v) =>
        StartWorkQueueFactoryItemResponse.parse(v),
      ),
    issues: (id, state = "open") =>
      get(`${project(id)}/issues${qs({ state })}`, (v) => GithubIssuesResponse.parse(v)),
    prs: (id, state = "open") =>
      get(`${project(id)}/prs${qs({ state })}`, (v) => GithubPrsResponse.parse(v)),
    issue: (id, number) =>
      get(`${project(id)}/issues/${number}`, (v) => GithubIssueDetails.parse(v)),
    sync: (id) => post(`${project(id)}/sync`, {}, (v) => GithubSyncStatus.parse(v)),
    createIssue: (id, req) => post(`${project(id)}/issues`, req, (v) => GithubIssue.parse(v)),
    comment: (id, number, body) =>
      post(`${project(id)}/issues/${number}/comments`, { body }, (v) =>
        GithubCommentResponse.parse(v),
      ),
    setIssueState: (id, number, req) =>
      post(`${project(id)}/issues/${number}/state`, req, (v) => GithubIssue.parse(v)),
    closePr: (prId) => post(`/prs/${enc(prId)}/close`, {}, (v) => GithubPr.parse(v)),
    undo: (prId) => post(`/prs/${enc(prId)}/undo`, {}, (v) => UndoLocalChangeResponse.parse(v)),
    pr: (prId) => get(`/prs/${enc(prId)}`, (v) => GithubPrDetails.parse(v)),
    prDiff: (prId) => get(`/prs/${enc(prId)}/diff`, (v) => GithubPrDiff.parse(v)),
    merge: (prId, req = {}) =>
      post(`/prs/${enc(prId)}/merge`, req, (v) => MergePrResponse.parse(v)),
    session: (id) => get(`/sessions/${enc(id)}/github`, (v) => SessionGithubResponse.parse(v)),
    triage: (id, number, req) =>
      post(`${project(id)}/issues/${number}/triage`, req, (v) => TriageIssueResult.parse(v)),
    techDebt: (id) => get(`${project(id)}/tech-debt`, (v) => TechDebtView.parse(v)),
    importTechDebt: (id, issueNumber) =>
      post(`${project(id)}/tech-debt/import`, { issueNumber }, (v) =>
        ImportTechDebtResponse.parse(v),
      ),
    setTechDebtFindingState: (id, req) =>
      http.call("PATCH", `${project(id)}/tech-debt/findings`, req, (v) => TechDebtFinding.parse(v)),
  };
}

type SessionAndConflictApi = Pick<
  CodeDenClient,
  | "updateSession"
  | "archiveSession"
  | "unarchiveSession"
  | "cancelWorktreeRemoval"
  | "listConflicts"
  | "resolveConflict"
>;

/** `PATCH /api/sessions/:id` and `/api/conflicts` (§8.4). */
export function httpSessionConflictApi(http: Fetcher): SessionAndConflictApi {
  return {
    updateSession: (id, patch) =>
      http.call("PATCH", `/sessions/${enc(id)}`, patch, (v) => Session.parse(v)),
    archiveSession: (id, opts) =>
      http.post(`/sessions/${enc(id)}/archive`, opts ?? {}, (v) => ArchiveSessionResponse.parse(v)),
    unarchiveSession: (id) =>
      http.post(`/sessions/${enc(id)}/unarchive`, {}, (v) => Session.parse(v)),
    cancelWorktreeRemoval: (id) =>
      http.post(`/sessions/${enc(id)}/worktree-cleanup/cancel`, {}, (v) => Session.parse(v)),
    listConflicts: (q = {}) =>
      http.get(`/conflicts${qs(q)}`, (v) => ConflictRecord.array().parse(v)),
    resolveConflict: (id, request) =>
      http.post(`/conflicts/${enc(id)}/resolve`, request, (v) => ResolveConflictResponse.parse(v)),
  };
}
