import {
  ConflictDecision,
  type CrossProjectChangePreview,
  type CrossProjectChangeResult,
  type DeleteProjectGroupResponse,
  type GithubConnection,
  type GithubPr,
  type GithubPrDetails,
  type IncomeGoal,
  IncomeGoal as IncomeGoalSchema,
  incomeGoalProgress,
  isFactoryMode,
  newSessionGoal,
  type ProjectGroup,
  type ProjectGroupStatus,
  type ProjectStatus,
  type SendOnceBatch,
  type SendOnceBatchesResponse,
  type SendOncePart,
  type SendOncePreview,
  type SendOncePreviewPart,
  type SendOnceResult,
  type Session,
  type StartSessionResponse,
  type TechDebtFinding,
  type TechDebtView,
  type WorkQueueEntry,
  type WorkSummary,
} from "@codeden/contracts";
import type { CodeDenClient } from "../client";
import { checks, mockIssues, mockPrs, searchPrChecksLater } from "./fixtures/github";
import { mockPrDiff } from "./fixtures/github-pr-diffs";
import { makeSession } from "./fixtures/helpers";
import { uid } from "./live";
import type { MockWorld } from "./world";

const delay = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

const now = () => new Date().toISOString();

const connection: GithubConnection = {
  connected: true,
  source: "gh",
  login: "leon",
  message: null,
};

type OrchestrationParts = Pick<
  CodeDenClient,
  "orchestration" | "github" | "updateSession" | "listConflicts" | "resolveConflict"
>;

interface Deps {
  sendMessage: CodeDenClient["sendMessage"];
  /** Start a fresh agent session for a forced conflict; returns its id. */
  createSession: (projectId: string, prompt: string, workKey: string) => string;
}

function summary(s: Session): WorkSummary {
  return {
    kind: "session",
    id: s.id,
    sessionId: s.id,
    projectId: s.projectId,
    startedBy: s.startedBy,
    purpose: s.purpose,
    workKey: s.workKey,
    scope: s.scope,
    progress: s.progress,
    status: s.status,
    startedAt: s.createdAt,
  };
}

/** Orchestration, conflicts and GitHub for the mock client. */
export function mockOrchestration(world: MockWorld, deps: Deps): OrchestrationParts {
  /** Work-queue entries sent to a PM and still pending in the mock (never delivered). */
  const sentToPm = new Set<string>();
  /** Imported tech-debt findings, deduped by source identity + external id. */
  const debt: TechDebtFinding[] = [];
  const debtView = (projectId: string): TechDebtView => {
    const project = world.snapshot.projects.find((p) => p.id === projectId);
    const repo =
      project?.kind === "github" ? `${project.github.owner}/${project.github.repo}` : null;
    const day = 86_400_000;
    const ageDays = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / day));
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const issues = mockIssues
      .filter((i) => i.projectId === projectId && i.state === "open")
      .sort((a, b) => cmp(a.updatedAt, b.updatedAt));
    const prs = mockPrs
      .filter((p) => p.projectId === projectId && (p.state === "open" || p.state === "draft"))
      .sort((a, b) => cmp(a.updatedAt, b.updatedAt));
    const findings = debt.filter((f) => f.projectId === projectId);
    const labels = new Map<string, number>();
    for (const issue of issues)
      for (const label of issue.labels) labels.set(label, (labels.get(label) ?? 0) + 1);
    const staleIssue = Date.now() - 30 * day;
    const stalePr = Date.now() - 7 * day;
    return {
      projectId,
      repo,
      sync: { lastSyncAt: null, lastError: null },
      counts: {
        openIssues: issues.length,
        staleIssues: issues.filter((i) => Date.parse(i.updatedAt) < staleIssue).length,
        openPrs: prs.length,
        stalePrs: prs.filter((p) => Date.parse(p.updatedAt) < stalePr).length,
        failingPrs: prs.filter((p) => p.checks.state === "failure").length,
        findingsOpen: findings.filter((f) => f.status === "open").length,
        findingsFixed: findings.filter((f) => f.status === "fixed").length,
        findingsDismissed: findings.filter((f) => f.status === "dismissed").length,
      },
      labelCounts: [...labels]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || cmp(a.label, b.label))
        .slice(0, 12),
      issues: issues.map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.url,
        author: issue.author,
        labels: issue.labels,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        ageDays: ageDays(issue.updatedAt),
        stale: Date.parse(issue.updatedAt) < staleIssue,
        comments: issue.comments,
        sessionIds: issue.sessionIds,
      })),
      prs: prs.map((pr) => ({
        number: pr.number,
        title: pr.title,
        url: pr.url,
        state: pr.state === "draft" ? ("draft" as const) : ("open" as const),
        checks: pr.checks.state,
        failingChecks: pr.checks.checks
          .filter((c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion))
          .map((c) => c.name),
        reviewDecision: pr.reviewDecision,
        updatedAt: pr.updatedAt,
        ageDays: ageDays(pr.updatedAt),
        stale: Date.parse(pr.updatedAt) < stalePr,
        sessionId: pr.sessionId,
      })),
      findings,
      generatedAt: now(),
    };
  };
  const roleSession = (role: "orchestrator" | "pm", projectId: string | null) =>
    world.snapshot.sessions.find(
      (s) =>
        s.role === role && !s.archivedAt && (role === "orchestrator" || s.projectId === projectId),
    );
  const ensure = (role: "orchestrator" | "pm", projectId: string | null): Session => {
    const found = roleSession(role, projectId);
    if (found) return found;
    const session = makeSession({
      id: uid("s"),
      projectId,
      role,
      status: "idle",
      provider: "claude",
      model: "sonnet",
      purpose: role === "pm" ? "Project manager" : "Orchestrator",
      workKey: role === "pm" ? `pm:${projectId}` : "orchestrator:main",
    });
    world.emitDomain({ type: "session.created", sessionId: null, payload: { session } });
    return session;
  };
  const projectStatus = (projectId: string): ProjectStatus => {
    const project = world.snapshot.projects.find((p) => p.id === projectId);
    const sessions = world.snapshot.sessions.filter(
      (s) => s.projectId === projectId && s.role === "agent",
    );
    const inbox = world.snapshot.inbox.filter(
      (i) => i.projectId === projectId && i.status === "open",
    );
    return {
      project: {
        id: projectId,
        name: project?.name ?? projectId,
        kind: project?.kind ?? "local",
        mode: project?.autonomyMode ?? "assisted",
      },
      running: sessions
        .filter((s) => ["starting", "running", "waiting"].includes(s.status))
        .map(summary),
      queued: sessions.filter((s) => s.status === "queued").map(summary),
      scheduled: world.snapshot.scheduled.filter((r) => r.projectId === projectId),
      inbox: {
        open: inbox.length,
        items: inbox.map((i) => ({
          id: i.id,
          kind: i.kind,
          title: i.title,
          sessionId: i.sessionId,
        })),
      },
      recent: [],
      factory: null,
    };
  };
  // PR 57's checks move on 20 s after the mock starts, so the next refetch shows a check finish.
  const startedAt = Date.now();
  const live = (p: GithubPrDetails): GithubPrDetails =>
    p.number === 57 && Date.now() - startedAt > 20_000
      ? { ...p, checks: checks(searchPrChecksLater) }
      : p;
  const prsFor = (projectId: string): GithubPr[] =>
    mockPrs
      .filter((p) => p.projectId === projectId)
      .map(live)
      .map(
        ({ body: _b, additions: _a, deletions: _d, changedFiles: _c, files: _f, ...rest }) => rest,
      );
  const prById = (id: string) => {
    const found = mockPrs.find((p) => p.id === id);
    if (!found) throw new Error(`No PR ${id}`);
    return live(found);
  };
  const activeProjects = () => world.snapshot.projects.filter((p) => !p.archivedAt);
  const previews = new Map<string, SendOncePreview>();
  let batches: SendOnceBatch[] = [];
  let income: IncomeGoal = IncomeGoalSchema.parse({});
  const partStatus = (sessionId: string | null) =>
    sessionId
      ? (world.snapshot.sessions.find((s) => s.id === sessionId)?.status ?? "failed")
      : null;
  let groups: ProjectGroup[] = [];
  const refresh = (batch: SendOnceBatch): SendOnceBatch => ({
    ...batch,
    items: batch.items.map((item) => {
      const status = partStatus(item.sessionId);
      return status
        ? { ...item, status, done: ["idle", "completed", "failed", "stopped"].includes(status) }
        : item;
    }),
  });
  /** Start one mock session per part that `unassignedReason` lets through; shared by both sends. */
  const startParts = (
    parts: SendOncePart[],
    unassignedReason: (part: SendOncePart) => string | null,
  ) => {
    const items: SendOnceBatch["items"] = [];
    const unassigned: SendOnceBatch["unassigned"] = [];
    for (const part of parts) {
      const reason = unassignedReason(part);
      if (reason || !part.projectId) {
        unassigned.push({
          partId: part.id,
          text: part.text,
          reason: reason ?? "No project assigned",
        });
        continue;
      }
      const sessionId = deps.createSession(
        part.projectId,
        part.text,
        `request:${part.title ?? part.text.slice(0, 40)}`,
      );
      const status = partStatus(sessionId) ?? "queued";
      items.push({
        partId: part.id,
        projectId: part.projectId,
        projectName: part.projectName ?? null,
        text: part.text,
        title: part.title ?? null,
        sessionId,
        link: `/sessions/${sessionId}`,
        status,
        done: ["idle", "completed", "failed", "stopped"].includes(status),
        error: null,
      });
    }
    return { items, unassigned };
  };
  const groupOf = (groupId: string): ProjectGroup => {
    const group = groups.find((g) => g.id === groupId);
    if (!group) throw new Error("Group not found");
    return group;
  };
  const activeProjectOf = (projectId: string) => {
    const project = activeProjects().find((p) => p.id === projectId);
    if (!project) throw new Error(`No project ${projectId}`);
    return project;
  };
  const assertGroupNameFree = (name: string, exceptId?: string) => {
    if (groups.some((g) => g.id !== exceptId && g.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`A group named “${name}” already exists`);
    }
  };

  return {
    async updateSession(id, patch) {
      const session = world.snapshot.sessions.find((s) => s.id === id);
      if (!session) throw new Error("Session not found");
      const { goal: setGoal, goalState, ...rest } = patch;
      const goal = setGoal
        ? newSessionGoal(setGoal, now())
        : goalState && session.goal
          ? goalState === "paused"
            ? { ...session.goal, state: "paused" as const, pausedReason: "user" as const }
            : goalState === "stopped"
              ? { ...session.goal, state: "stopped" as const }
              : // Resume only from paused/stopped, counters kept; an ended goal stays ended.
                session.goal.state === "paused" || session.goal.state === "stopped"
                ? { ...session.goal, state: "active" as const }
                : session.goal
          : session.goal;
      const next = {
        ...session,
        ...rest,
        ...(goal !== undefined ? { goal } : {}),
        updatedAt: now(),
      } as Session;
      world.emitDomain({ type: "session.updated", sessionId: id, payload: { session: next } });
      return next;
    },
    listConflicts: (q = {}) =>
      delay(world.conflicts.filter((c) => !q.projectId || c.projectId === q.projectId)),
    async resolveConflict(id, request) {
      const record = world.conflicts.find((c) => c.id === id);
      if (!record) throw new Error("Conflict not found");
      world.conflicts = world.conflicts.filter((c) => c.id !== id);
      // Like the server: `start` replaces the saved request; only the decision is kept.
      const decision = ConflictDecision.parse(request);
      const text = request.start?.input?.text || record.request.purpose;
      let result: StartSessionResponse = { status: "skipped" };
      if (decision.resolution === "join") {
        await deps.sendMessage(decision.sessionId, { text }, "queue");
        result = { status: "joined", sessionId: decision.sessionId };
      }
      if (decision.resolution === "force" && record.projectId) {
        const sessionId = deps.createSession(
          record.projectId,
          text.split("\n")[0] || record.request.purpose,
          request.start?.workKey ?? record.request.workKey,
        );
        result = { status: "started", sessionId };
      }
      const now = new Date().toISOString();
      const item = world.snapshot.inbox.find((i) => i.id === id);
      if (item)
        world.emitDomain({
          type: "inbox.updated",
          sessionId: null,
          payload: { item: { ...item, status: "resolved", resolvedAt: now, updatedAt: now } },
        });
      return {
        conflict: { ...record, status: "resolved", resolution: decision, resolvedAt: now },
        result,
      };
    },
    orchestration: {
      ensure: (role, projectId) => delay(ensure(role, projectId)),
      async send(role, projectId, input, whenBusy = "queue") {
        const session = ensure(role, projectId);
        // Like the server: a message to a busy role session waits in its queue.
        await deps.sendMessage(session.id, input, whenBusy === "steer" ? "steer" : "queue");
        return { sessionId: session.id, status: "sent" };
      },
      // Like the server: archive the current role session and start an empty one.
      async startFresh(role, projectId, sessionId) {
        const current = roleSession(role, projectId);
        if (current?.id !== sessionId)
          throw new Error("This is no longer the current conversation");
        if (current.status === "running" || current.status === "waiting") {
          throw new Error("A turn is running. Wait for it to finish, then start fresh.");
        }
        const archived = { ...current, status: "stopped" as const, archivedAt: now() };
        world.emitDomain({
          type: "session.updated",
          sessionId: current.id,
          payload: { session: archived },
        });
        return delay({ session: ensure(role, projectId), archivedSessionId: current.id });
      },
      projectStatus: (id) => delay(projectStatus(id)),
      overview: () =>
        delay({
          generatedAt: new Date().toISOString(),
          projects: world.snapshot.projects.map((p) => projectStatus(p.id)),
          sharedWork: [],
          pmMessages: [],
        }),
      notices: () => delay([]),
      async previewSendOnce(text) {
        const projects = activeProjects();
        const parts: SendOncePreviewPart[] = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const project = projects.find((p) => line.toLowerCase().includes(p.name.toLowerCase()));
            return {
              id: uid("sop"),
              projectId: project?.id ?? null,
              projectName: project?.name ?? null,
              text: line,
              title: line.slice(0, 80),
              assigned: Boolean(project),
              reason: project ? null : "No project named in this part",
            };
          });
        const preview: SendOncePreview = {
          id: uid("so"),
          originalText: text,
          parts: parts.length
            ? parts
            : [
                {
                  id: uid("sop"),
                  projectId: projects[0]?.id ?? null,
                  projectName: projects[0]?.name ?? null,
                  text,
                  title: text.slice(0, 80),
                  assigned: Boolean(projects[0]),
                  reason: projects[0] ? null : "No projects to send to",
                },
              ],
          createdAt: now(),
        };
        previews.set(preview.id, preview);
        return delay(preview);
      },
      async updateSendOncePreview(previewId, parts) {
        const preview = previews.get(previewId);
        if (!preview) throw new Error("Preview not found");
        const projects = activeProjects();
        const next: SendOncePreview = {
          ...preview,
          parts: parts.map((part) => {
            const project = projects.find((p) => p.id === part.projectId);
            // Like the server: a part's title is derived from its (edited) text.
            const firstLine = (part.text.split(/\r?\n/).find((l) => l.trim()) ?? part.text).trim();
            return {
              ...part,
              projectName: project?.name ?? null,
              title: firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine,
              assigned: Boolean(project),
              reason: project ? null : "No project assigned",
            };
          }),
        };
        previews.set(previewId, next);
        return delay(next);
      },
      async sendOnce(previewId, parts: SendOncePart[]) {
        const preview = previews.get(previewId);
        if (!preview) throw new Error("Preview not found");
        // Like the server: a group preview enforces its group's membership on either send path.
        if (preview.groupId) {
          const group = groupOf(preview.groupId);
          for (const part of parts) {
            if (part.projectId && !group.projectIds.includes(part.projectId)) {
              throw new Error("A part's project is not in this group");
            }
          }
        }
        const { items, unassigned } = startParts(parts, (part) =>
          part.projectId ? null : "No project assigned",
        );
        const batch: SendOnceBatch = {
          id: uid("sob"),
          originalText: preview.originalText,
          ...(preview.groupId ? { groupId: preview.groupId } : {}),
          createdAt: now(),
          items,
          unassigned,
        };
        batches = [batch, ...batches];
        previews.delete(previewId);
        const result: SendOnceResult = {
          previewId,
          batchId: batch.id,
          items,
          unassigned,
        };
        return delay(result);
      },
      async sendOnceBatches() {
        const response: SendOnceBatchesResponse = { batches: batches.map(refresh) };
        return delay(response);
      },
      async sendOnceBatch(batchId) {
        const batch = batches.find((b) => b.id === batchId);
        if (!batch) throw new Error("Batch not found");
        return delay(refresh(batch));
      },
      // The income goal (#37), in memory like the server's settings copy, judged at call time.
      incomeGoal: () => delay(incomeGoalProgress(income, Date.now())),
      async setIncomeGoal(req) {
        income = {
          ...income,
          goalAmount: req.goalAmount,
          period: req.period,
          currency: req.currency,
        };
        return delay(incomeGoalProgress(income, Date.now()));
      },
      async updateIncomeFigure(req) {
        if (income.goalAmount === null) throw new Error("Set a goal before pasting a figure");
        income =
          req.currentAmount === null
            ? { ...income, currentAmount: null, sourceLabel: null, updatedAt: null }
            : {
                ...income,
                currentAmount: req.currentAmount,
                sourceKind: "manual",
                sourceLabel: req.sourceLabel?.trim() || income.sourceLabel || "Manual entry",
                updatedAt: new Date().toISOString(),
              };
        return delay(incomeGoalProgress(income, Date.now()));
      },
      async clearIncomeFigure() {
        income = { ...income, currentAmount: null, sourceLabel: null, updatedAt: null };
        return delay(incomeGoalProgress(income, Date.now()));
      },
      async clearIncomeGoal() {
        income = {
          ...income,
          goalAmount: null,
          currency: null,
          currentAmount: null,
          sourceLabel: null,
          updatedAt: null,
        };
        return delay(incomeGoalProgress(income, Date.now()));
      },
      async projectGroups() {
        return delay({ groups });
      },
      async createProjectGroup(request) {
        const name = request.name.trim();
        assertGroupNameFree(name);
        const projectIds = [...new Set(request.projectIds ?? [])];
        for (const projectId of projectIds) activeProjectOf(projectId);
        const group: ProjectGroup = {
          id: uid("pg"),
          name,
          projectIds,
          createdAt: now(),
          updatedAt: now(),
        };
        groups = [...groups, group];
        return delay(group);
      },
      async renameProjectGroup(groupId, name) {
        const group = groupOf(groupId);
        const clean = name.trim();
        if (clean === group.name) return delay(group);
        assertGroupNameFree(clean, groupId);
        const next: ProjectGroup = { ...group, name: clean, updatedAt: now() };
        groups = groups.map((g) => (g.id === groupId ? next : g));
        return delay(next);
      },
      async deleteProjectGroup(groupId): Promise<DeleteProjectGroupResponse> {
        groupOf(groupId);
        groups = groups.filter((g) => g.id !== groupId);
        return delay({ groupId, deleted: true });
      },
      async addProjectToGroup(groupId, projectId) {
        const group = groupOf(groupId);
        activeProjectOf(projectId);
        if (group.projectIds.includes(projectId)) return delay(group);
        const next: ProjectGroup = {
          ...group,
          projectIds: [...group.projectIds, projectId],
          updatedAt: now(),
        };
        groups = groups.map((g) => (g.id === groupId ? next : g));
        return delay(next);
      },
      async removeProjectFromGroup(groupId, projectId) {
        const group = groupOf(groupId);
        if (!group.projectIds.includes(projectId)) return delay(group);
        const next: ProjectGroup = {
          ...group,
          projectIds: group.projectIds.filter((p) => p !== projectId),
          updatedAt: now(),
        };
        groups = groups.map((g) => (g.id === groupId ? next : g));
        return delay(next);
      },
      async projectGroupStatus(groupId): Promise<ProjectGroupStatus> {
        const group = groupOf(groupId);
        const all = new Map(world.snapshot.projects.map((p) => [p.id, p]));
        const entries = group.projectIds.map((projectId) => {
          const project = all.get(projectId);
          if (!project) {
            return {
              projectId,
              projectName: projectId,
              archivedAt: null,
              needsYouCount: 0,
              status: null,
            };
          }
          const status = projectStatus(projectId);
          return {
            projectId,
            projectName: project.name,
            archivedAt: project.archivedAt,
            needsYouCount: status.inbox.open,
            status,
          };
        });
        return delay({
          group,
          projects: entries,
          needsYouCount: entries.reduce((n, e) => n + e.needsYouCount, 0),
          workingCount: entries.reduce(
            (n, e) => n + (e.status ? e.status.running.length + e.status.queued.length : 0),
            0,
          ),
          crossProjectBatches: batches
            .filter((b) => b.groupId === groupId)
            .slice(0, 5)
            .map(refresh),
        });
      },
      async previewCrossProjectChange(groupId, brief): Promise<CrossProjectChangePreview> {
        const group = groupOf(groupId);
        const active = group.projectIds.flatMap((projectId) => {
          const project = activeProjects().find((p) => p.id === projectId);
          return project ? [{ id: project.id, name: project.name }] : [];
        });
        if (!active.length) throw new Error("This group has no active projects to send to");
        const preview: SendOncePreview = {
          id: uid("so"),
          originalText: brief,
          parts: active.map((project) => ({
            id: uid("sop"),
            projectId: project.id,
            projectName: project.name,
            text: brief,
            title: brief.slice(0, 80),
            assigned: true,
            reason: null,
          })),
          groupId,
          createdAt: now(),
        };
        previews.set(preview.id, preview);
        return delay({ groupId, groupName: group.name, preview });
      },
      async sendCrossProjectChange(groupId, previewId, parts): Promise<CrossProjectChangeResult> {
        const group = groupOf(groupId);
        const preview = previews.get(previewId);
        if (!preview) throw new Error("Preview not found");
        if (preview.groupId !== groupId) {
          throw new Error("This preview was not planned from that group");
        }
        for (const part of parts) {
          if (part.projectId && !group.projectIds.includes(part.projectId)) {
            throw new Error("A part's project is not in this group");
          }
        }
        const { items, unassigned } = startParts(parts, (part) =>
          !part.projectId
            ? "No project assigned"
            : activeProjects().some((p) => p.id === part.projectId)
              ? null
              : "The project is gone or archived",
        );
        const batch: SendOnceBatch = {
          id: uid("sob"),
          originalText: preview.originalText,
          groupId,
          createdAt: now(),
          items,
          unassigned,
        };
        batches = [batch, ...batches];
        previews.delete(previewId);
        return delay({ groupId, previewId, batchId: batch.id, items, unassigned });
      },
    },
    github: {
      connection: () => delay(connection),
      async workQueue(q = {}) {
        const kind = q.kind ?? "all";
        const limit = typeof q.limit === "number" ? q.limit : 50;
        const scoped = world.snapshot.projects.filter((p) => !q.projectId || p.id === q.projectId);
        const byId = new Map(
          scoped.filter((p) => p.kind === "github").map((p) => [p.id, p] as const),
        );
        const openIssues = mockIssues.filter((i) => i.state === "open" && byId.has(i.projectId));
        const openPrs = mockPrs.filter(
          (p) => (p.state === "open" || p.state === "draft") && byId.has(p.projectId),
        );
        const olderIsos =
          typeof q.olderThanDays === "number"
            ? new Date(Date.now() - q.olderThanDays * 86_400_000).toISOString()
            : undefined;
        const entries: WorkQueueEntry[] = [];
        if (kind === "all" || kind === "issue") {
          for (const issue of openIssues) {
            const project = byId.get(issue.projectId);
            if (project?.kind !== "github") continue;
            if (q.label && !issue.labels.includes(q.label)) continue;
            if (olderIsos && issue.updatedAt >= olderIsos) continue;
            entries.push({
              kind: "issue",
              projectId: issue.projectId,
              projectName: project.name,
              repo: `${project.github.owner}/${project.github.repo}`,
              number: issue.number,
              title: issue.title,
              url: issue.url,
              author: issue.author,
              updatedAt: issue.updatedAt,
              waitingSince: issue.updatedAt,
              linkedSessionIds: issue.sessionIds,
              labels: issue.labels,
              comments: issue.comments,
              createdAt: issue.createdAt,
              sessionIds: issue.sessionIds,
            });
          }
        }
        if (kind !== "issue" && !q.label) {
          for (const pr of openPrs) {
            if (kind === "failing_checks" && pr.checks.state !== "failure") continue;
            if (olderIsos && pr.updatedAt >= olderIsos) continue;
            const project = byId.get(pr.projectId);
            if (project?.kind !== "github") continue;
            const { state, total, passed, failed, pending } = pr.checks;
            entries.push({
              kind: "pr",
              projectId: pr.projectId,
              projectName: project.name,
              repo: `${project.github.owner}/${project.github.repo}`,
              number: pr.number,
              title: pr.title,
              url: pr.url,
              author: pr.author,
              updatedAt: pr.updatedAt,
              waitingSince: pr.updatedAt,
              linkedSessionIds: pr.sessionId ? [pr.sessionId] : [],
              id: pr.id,
              state: pr.state === "draft" ? "draft" : "open",
              headBranch: pr.headBranch,
              baseBranch: pr.baseBranch,
              checks: {
                state,
                total,
                passed,
                failed,
                pending,
                failingChecks: pr.checks.checks
                  .filter(
                    (c) =>
                      c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion),
                  )
                  .map((c) => c.name),
              },
              reviewDecision: pr.reviewDecision,
              sessionId: pr.sessionId,
            });
          }
        }
        const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
        entries.sort(
          (a, b) =>
            cmp(b.updatedAt, a.updatedAt) || cmp(b.projectId, a.projectId) || b.number - a.number,
        );
        let rest = entries;
        if (q.cursor) {
          const [at = "", num = "0", pid = ""] = q.cursor.split("|", 3) as [
            string?,
            string?,
            string?,
          ];
          rest = entries.filter(
            (e) =>
              e.updatedAt < at ||
              (e.updatedAt === at && e.projectId < pid) ||
              (e.updatedAt === at && e.projectId === pid && e.number < Number(num)),
          );
        }
        const page = rest.slice(0, limit);
        const last = page.at(-1);
        return delay({
          connection,
          entries: page,
          nextCursor:
            rest.length > limit && last
              ? `${last.updatedAt}|${last.number}|${last.projectId}`
              : null,
          counts: {
            issues: openIssues.length,
            prs: openPrs.length,
            failingChecks: openPrs.filter((p) => p.checks.state === "failure").length,
            projects: scoped.length,
          },
          projects: world.snapshot.projects.map((p) => {
            const factoryBlockedBy =
              p.kind !== "github"
                ? "Local-only project: the factory needs a GitHub project"
                : p.archivedAt
                  ? "Project is archived"
                  : !isFactoryMode(p.autonomyMode)
                    ? "Factory is off for this project"
                    : p.killSwitch
                      ? "Factory kill switch is on"
                      : null;
            return {
              id: p.id,
              name: p.name,
              kind: p.kind === "github" ? ("github" as const) : ("local" as const),
              repo: p.kind === "github" ? `${p.github.owner}/${p.github.repo}` : null,
              lastSyncAt: null,
              sync: p.kind === "github" ? ("never_synced" as const) : ("local_only" as const),
              lastError: null,
              factoryEnabled: factoryBlockedBy === null,
              factoryBlockedBy,
            };
          }),
        });
      },
      sendToPm: (req) => {
        const key = `${req.projectId}:${req.kind}:${req.number}`;
        const noticeId = `work-queue.send-to-pm:${key}`;
        if (sentToPm.has(key)) {
          return delay({
            status: "already_pending" as const,
            noticeId,
            reason:
              "Already sent to this project's PM and not yet delivered — it arrives with the PM's next turn.",
          });
        }
        sentToPm.add(key);
        return delay({ status: "sent" as const, noticeId, reason: null });
      },
      startFactoryItem: (req) => {
        const project = world.snapshot.projects.find((p) => p.id === req.projectId);
        if (!project) return Promise.reject(new Error("Project not found"));
        if (project.kind !== "github") {
          return Promise.reject(
            new Error("Local-only project: the factory needs a GitHub project"),
          );
        }
        if (project.archivedAt) return Promise.reject(new Error("Project is archived"));
        if (!isFactoryMode(project.autonomyMode)) {
          return Promise.reject(new Error("Factory is off for this project"));
        }
        if (project.killSwitch) {
          return Promise.reject(new Error("Factory kill switch is on"));
        }
        return delay({
          status: "tick_requested" as const,
          itemId: null,
          reason:
            "No factory item yet — the loop was asked to tick and picks up eligible work itself.",
        });
      },
      issues: (projectId) =>
        delay({
          connection,
          sync: null,
          issues: mockIssues.filter((i) => i.projectId === projectId),
        }),
      prs: (projectId) => delay({ connection, sync: null, prs: prsFor(projectId) }),
      async issue(projectId, number) {
        const found = mockIssues.find((i) => i.projectId === projectId && i.number === number);
        if (!found) throw new Error("Issue not found");
        return delay({ ...found, recentComments: [] });
      },
      sync: (projectId) =>
        delay({
          projectId,
          lastSyncAt: new Date().toISOString(),
          lastSuccessfulSyncAt: new Date().toISOString(),
          lastError: null,
          intervalMs: 60_000,
          nextSyncAt: null,
          rateLimited: false,
          rateLimitResetAt: null,
        }),
      pr: (id) => delay(prById(id)),
      prDiff: (id) => delay(mockPrDiff(prById(id)), 300),
      merge: () => delay({ merged: true, sha: "9f8e7d6" }),
      async session(sessionId) {
        const session = world.snapshot.sessions.find((s) => s.id === sessionId);
        const pr = mockPrs.find((p) => p.sessionId === sessionId);
        return delay({
          connection,
          issue: session?.issue ?? null,
          pr: pr ? (prsFor(pr.projectId).find((p) => p.id === pr.id) ?? null) : null,
        });
      },
      async createIssue(projectId, req) {
        const number = Math.max(0, ...mockIssues.map((i) => i.number)) + 1;
        const now = new Date().toISOString();
        const issue = {
          projectId,
          number,
          title: req.title,
          state: "open" as const,
          url: `https://github.com/acme/storefront/issues/${number}`,
          labels: req.labels ?? [],
          author: "you",
          body: req.body ?? "",
          comments: 0,
          createdAt: now,
          updatedAt: now,
          closedAt: null,
          sessionIds: [],
        };
        mockIssues.push(issue);
        return delay(issue);
      },
      async triage(projectId, number, req) {
        const issue = mockIssues.find((i) => i.projectId === projectId && i.number === number);
        if (!issue) throw new Error("Issue not found");
        return delay({ issue, decision: req.decision, commentUrl: null, closed: false });
      },
      techDebt: (projectId) => delay(debtView(projectId)),
      importTechDebt: (projectId, req) => {
        const project = world.snapshot.projects.find((p) => p.id === projectId);
        if (!project || project.kind !== "github") {
          return Promise.reject(new Error("A local-only project has no issue list"));
        }
        const number = Number(req.issue.replace(/^.*#/, "").replace(/\D/g, ""));
        const issue = mockIssues.find((i) => i.projectId === projectId && i.number === number);
        if (!issue) return Promise.reject(new Error(`Issue ${req.issue} is not synced yet`));
        const sourceRef = `${project.github.owner}/${project.github.repo}#${number}`;
        let added = 0;
        let alreadyKnown = 0;
        for (const line of (issue.body ?? "").split(/\r?\n/)) {
          const match =
            /^\s*[-*+]\s+\[([ xX])\]\s+(?:\*\*LOW\*\*|\[LOW\]|LOW)\s*[:.\-–—]?\s*`?([^\s`]+:\d+)`?\s*[:.\-–—]?\s*(.+)$/i.exec(
              line,
            );
          const location = match?.[2];
          const text = match?.[3];
          if (!location || !text) continue;
          const externalId = `mock:${location}:${text}`;
          if (debt.some((f) => f.sourceRef === sourceRef && f.externalId === externalId)) {
            alreadyKnown++;
            continue;
          }
          debt.push({
            projectId,
            source: "github_issue",
            sourceRef,
            externalId,
            location,
            text,
            receipt: null,
            pr: null,
            date: null,
            status: match[1] === " " ? "open" : "fixed",
            reason: null,
            importedAt: now(),
            updatedAt: now(),
          });
          added++;
        }
        return delay({ result: { added, alreadyKnown, ignored: 0 }, view: debtView(projectId) });
      },
      techDebtAction: (projectId, action) => {
        const index = debt.findIndex(
          (f) =>
            f.projectId === projectId &&
            f.source === action.finding.source &&
            f.sourceRef === action.finding.sourceRef &&
            f.externalId === action.finding.externalId,
        );
        if (index < 0) return Promise.reject(new Error("Tech debt finding not found"));
        const status =
          action.action === "fixed" ? "fixed" : action.action === "dismiss" ? "dismissed" : "open";
        debt[index] = {
          ...debt[index]!,
          status,
          reason: action.action === "dismiss" ? action.reason : null,
          updatedAt: now(),
        };
        return delay(debtView(projectId));
      },
    },
  };
}
