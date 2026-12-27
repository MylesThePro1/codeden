import {
  ConflictDecision,
  type CrossProjectChangePreview,
  type CrossProjectChangeResult,
  type DeleteGroupMemoryEntryResponse,
  type DeleteProjectGroupResponse,
  type GithubConnection,
  type GithubIssue,
  type GithubPr,
  type GithubPrDetails,
  type GroupMemoryEntriesResponse,
  type GroupMemoryEntry,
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
  TECH_DEBT_STALE_PR_DAYS,
  type TechDebtFinding,
  type TechDebtSignals,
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
  /** Imported tech-debt findings, keyed `source:externalId` (#201). */
  const techDebt = new Map<string, TechDebtFinding>();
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
  let groupMemory: GroupMemoryEntry[] = [];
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
          description: request.description ?? null,
          projectIds,
          sharing: { skills: false, memory: false, ...request.sharing },
          skills: request.skills ?? [],
          createdAt: now(),
          updatedAt: now(),
        };
        groups = [...groups, group];
        return delay(group);
      },
      async updateProjectGroup(groupId, patch) {
        const group = groupOf(groupId);
        const name = patch.name !== undefined ? patch.name.trim() : group.name;
        if (name !== group.name) assertGroupNameFree(name, groupId);
        const next: ProjectGroup = {
          ...group,
          name,
          description: patch.description !== undefined ? patch.description : group.description,
          sharing: { ...group.sharing, ...patch.sharing },
          skills: patch.skills ?? group.skills,
          updatedAt: now(),
        };
        groups = groups.map((g) => (g.id === groupId ? next : g));
        return delay(next);
      },
      async deleteProjectGroup(groupId): Promise<DeleteProjectGroupResponse> {
        groupOf(groupId);
        groups = groups.filter((g) => g.id !== groupId);
        groupMemory = groupMemory.filter((e) => e.groupId !== groupId);
        return delay({ groupId, deleted: true });
      },
      async projectGroupMemory(groupId): Promise<GroupMemoryEntriesResponse> {
        groupOf(groupId);
        return delay({ entries: groupMemory.filter((e) => e.groupId === groupId) });
      },
      async stageGroupMemory(groupId, request) {
        const group = groupOf(groupId);
        if (!group.sharing.memory) throw new Error(`“${group.name}” does not share its memory`);
        const at = now();
        const entry: GroupMemoryEntry = {
          id: uid("gme"),
          groupId,
          kind: request.kind ?? "fact",
          text: request.text.trim(),
          state: "staged",
          sourceProjectId: null,
          sourceSessionId: null,
          sourceRole: "user",
          createdAt: at,
          updatedAt: at,
          decidedAt: null,
        };
        groupMemory = [...groupMemory, entry];
        return delay(entry);
      },
      async updateGroupMemoryEntry(groupId, entryId, text) {
        const entry = groupMemory.find((e) => e.id === entryId && e.groupId === groupId);
        if (!entry) throw new Error("Memory entry not found");
        if (entry.state !== "staged") throw new Error("Only a staged entry can be edited");
        const next = { ...entry, text: text.trim(), updatedAt: now() };
        groupMemory = groupMemory.map((e) => (e.id === entryId ? next : e));
        return delay(next);
      },
      async decideGroupMemoryEntry(groupId, entryId, decision) {
        const entry = groupMemory.find((e) => e.id === entryId && e.groupId === groupId);
        if (!entry) throw new Error("Memory entry not found");
        if (entry.state !== "staged") throw new Error(`This entry is already ${entry.state}`);
        const next: GroupMemoryEntry = {
          ...entry,
          state: decision === "share" ? "shared" : "rejected",
          decidedAt: now(),
          updatedAt: now(),
        };
        groupMemory = groupMemory.map((e) => (e.id === entryId ? next : e));
        return delay(next);
      },
      async deleteGroupMemoryEntry(groupId, entryId): Promise<DeleteGroupMemoryEntryResponse> {
        groupMemory = groupMemory.filter((e) => !(e.id === entryId && e.groupId === groupId));
        return delay({ groupId, entryId, deleted: true });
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
        if (req.kind === "pr") {
          return Promise.reject(
            new Error(
              "The factory starts from issues, not pull requests: send the pull request to the PM instead.",
            ),
          );
        }
        return delay({
          status: "tick_requested" as const,
          itemId: null,
          reason:
            "No factory item yet — the loop was asked to tick and picks up eligible work itself.",
        });
      },
      issues: (projectId, state = "open") =>
        delay({
          connection,
          sync: null,
          issues: mockIssues
            .filter((i) => i.projectId === projectId && (state === "all" || i.state === state))
            .slice(0, 100),
        }),
      prs: (projectId, state = "open") =>
        delay({
          connection,
          sync: null,
          prs: prsFor(projectId)
            .filter((p) =>
              state === "all"
                ? true
                : state === "open"
                  ? p.state === "open" || p.state === "draft"
                  : p.state === "closed" || p.state === "merged",
            )
            .slice(0, 100),
        }),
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
      async comment(projectId, number) {
        const url = `https://github.com/acme/storefront/issues/${number}`;
        const issue = mockIssues.find((i) => i.projectId === projectId && i.number === number);
        if (issue) issue.comments++;
        return delay({ id: Date.now(), url });
      },
      async setIssueState(projectId, number, { state }) {
        const issue = mockIssues.find((i) => i.projectId === projectId && i.number === number);
        if (!issue) throw new Error("Issue not found");
        issue.state = state;
        return delay({ ...issue });
      },
      closePr: (id) => delay({ ...prById(id), state: "closed" as const }),
      undo: () => delay({ sha: "1a2b3c4" }),
      async triage(projectId, number, req) {
        const issue = mockIssues.find((i) => i.projectId === projectId && i.number === number);
        if (!issue) throw new Error("Issue not found");
        return delay({ issue, decision: req.decision, commentUrl: null, closed: false });
      },
      techDebt: (projectId) => {
        const project = world.snapshot.projects.find((p) => p.id === projectId);
        const openIssues = mockIssues.filter(
          (i) => i.projectId === projectId && i.state === "open",
        );
        const openPrs = prsFor(projectId).filter((p) => p.state === "open" || p.state === "draft");
        const labels = new Map<string, number>();
        for (const issue of openIssues)
          for (const label of issue.labels) labels.set(label, (labels.get(label) ?? 0) + 1);
        const findings = [...techDebt.values()]
          .filter((f) => f.projectId === projectId)
          .sort((a, b) => a.state.localeCompare(b.state) || b.updatedAt.localeCompare(a.updatedAt));
        const counts = { open: 0, fixed: 0, dismissed: 0 };
        for (const f of findings) counts[f.state]++;
        const oldest = (rows: Array<{ updatedAt: string }>) =>
          rows.map((r) => r.updatedAt).sort()[0] ?? null;
        return delay({
          projectId,
          repo:
            project?.kind === "github" ? `${project.github.owner}/${project.github.repo}` : null,
          signals: {
            issues: {
              open: openIssues.length,
              unlabeled: openIssues.filter((i) => i.labels.length === 0).length,
              byLabel: [...labels]
                .map(([label, count]) => ({ label, count }))
                .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
              aging: techDebtAging(openIssues),
              oldestUpdatedAt: oldest(openIssues),
            },
            prs: {
              open: openPrs.length,
              stale: openPrs.filter(
                (p) => Date.now() - Date.parse(p.updatedAt) > TECH_DEBT_STALE_PR_DAYS * 86_400_000,
              ).length,
              failingChecks: openPrs.filter((p) => p.checks.state === "failure").length,
              oldestUpdatedAt: oldest(openPrs),
              attention: openPrs
                .filter(
                  (p) =>
                    p.checks.state === "failure" ||
                    Date.now() - Date.parse(p.updatedAt) > TECH_DEBT_STALE_PR_DAYS * 86_400_000,
                )
                .map((p) => ({
                  number: p.number,
                  title: p.title,
                  url: p.url,
                  updatedAt: p.updatedAt,
                  checks: p.checks.state,
                  stale:
                    Date.now() - Date.parse(p.updatedAt) > TECH_DEBT_STALE_PR_DAYS * 86_400_000,
                  failingChecks: p.checks.state === "failure",
                }))
                .slice(0, 20),
            },
            staleAfterDays: TECH_DEBT_STALE_PR_DAYS,
          },
          findings,
          counts,
        });
      },
      async importTechDebt(projectId, issueNumber) {
        const issue = mockIssues.find((i) => i.projectId === projectId && i.number === issueNumber);
        if (!issue) throw new Error(`Issue #${issueNumber} is not synced`);
        const parsed = parseMockChecklist(issue.body ?? "");
        const findings: TechDebtFinding[] = [];
        let created = 0;
        for (const line of parsed) {
          const key = `github:${line.externalId}`;
          const known = techDebt.get(key);
          if (known) {
            findings.push(known);
            continue;
          }
          const at = new Date().toISOString();
          const { checked, ...rest } = line;
          const finding: TechDebtFinding = {
            projectId,
            source: "github",
            ...rest,
            issueNumber,
            url: issue.url,
            state: checked ? "fixed" : "open",
            createdAt: at,
            updatedAt: at,
          };
          techDebt.set(key, finding);
          findings.push(finding);
          created++;
        }
        return delay({
          issueNumber,
          created,
          existing: findings.length - created,
          ignored: 0,
          findings,
        });
      },
      setTechDebtFindingState: (projectId, req) => {
        const key = `${req.source}:${req.externalId}`;
        const found = techDebt.get(key);
        if (!found || found.projectId !== projectId)
          return Promise.reject(new Error("Finding not found"));
        const updated = { ...found, state: req.state, updatedAt: new Date().toISOString() };
        techDebt.set(key, updated);
        return delay(updated);
      },
    },
  };
}

/** Open issues per age bucket, the mock's version of the server's aggregation (#201). */
function techDebtAging(issues: GithubIssue[]): TechDebtSignals["issues"]["aging"] {
  const day = 86_400_000;
  const counts = { week: 0, month: 0, quarter: 0, older: 0 };
  for (const issue of issues) {
    const ms = Date.now() - Date.parse(issue.createdAt ?? issue.updatedAt);
    const bucket =
      ms < 7 * day ? "week" : ms < 30 * day ? "month" : ms < 90 * day ? "quarter" : "older";
    counts[bucket]++;
  }
  return (["week", "month", "quarter", "older"] as const).map((bucket) => ({
    bucket,
    count: counts[bucket],
  }));
}

interface MockParsedFinding {
  externalId: string;
  severity: TechDebtFinding["severity"];
  title: string;
  detail: string;
  path: string | null;
  line: number | null;
  checked: boolean;
}

/** The mock's small stand-in for the server's checklist parser (#201), same line shape. */
function parseMockChecklist(body: string): MockParsedFinding[] {
  const checkbox = /^\s*[-*+]\s*\[([ xX])\]\s*(LOW|MEDIUM|HIGH)\s*:\s*(.+)$/i;
  const findings: MockParsedFinding[] = [];
  const seen = new Set<string>();
  for (const raw of body.split(/\r?\n/)) {
    const m = checkbox.exec(raw);
    if (!m) continue;
    const severity = (m[2] ?? "low").toLowerCase() as TechDebtFinding["severity"];
    const subject = (m[3] ?? "").trim();
    const sm = /^(\S+?)(?::(\d+))?(?:\s+([\s\S]*))?$/.exec(subject);
    const token = sm?.[1] ?? "";
    const isPath = token.includes("/") || /\.[A-Za-z0-9]{1,10}$/.test(token);
    const path = isPath ? token : null;
    const line = isPath && sm?.[2] ? Number(sm[2]) : null;
    const title = (isPath ? (sm?.[3] ?? subject) : subject).trim();
    const externalId = `checklist-${hashText(`${severity}|${path ?? ""}|${line ?? ""}|${title}`)}`;
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    findings.push({
      externalId,
      severity,
      title,
      detail: `${m[2]}: ${subject}`,
      path,
      line,
      checked: (m[1] ?? " ").toLowerCase() === "x",
    });
  }
  return findings;
}

/** A short stable string hash for the mock's finding ids (no node:crypto in the web app). */
function hashText(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  return hash.toString(16).padStart(8, "0");
}
