import {
  Artifact,
  Automation,
  type AutomationRun,
  AzureDevOpsRepo,
  GroupMemoryEntry,
  InboxItem,
  type ItemRecord,
  inboxAttempts,
  MemoryEntry,
  Project,
  Session,
  type Thread,
  type Turn,
} from "@codeden/contracts";
import type { TurnRecord } from "../events/reducer/types";
import type {
  artifacts,
  automationRuns,
  automations,
  inboxItems,
  items,
  memoryEntries,
  projectGroupMemoryEntries,
  projects,
  sessions,
  threads,
  turns,
} from "./schema";

/** Mapping between contract entities and projection rows. Rows are validated on the way out. */

type ProjectRow = typeof projects.$inferSelect;
type SessionRow = typeof sessions.$inferSelect;
type InboxRow = typeof inboxItems.$inferSelect;
type RunRow = typeof automationRuns.$inferSelect;
type MemoryRow = typeof memoryEntries.$inferSelect;
type AutomationRow = typeof automations.$inferSelect;

export function projectToRow(p: Project): ProjectRow {
  return {
    id: p.id,
    kind: p.kind,
    name: p.name,
    slug: p.slug,
    path: p.path,
    // Events written before the flag existed carry none: git, until the next detection.
    isGitRepo: p.isGitRepo ?? true,
    defaultBranch: p.defaultBranch,
    defaultProvider: p.defaultProvider,
    defaultModel: p.defaultModel,
    defaultEffort: p.defaultEffort,
    defaultSpeed: p.defaultSpeed ?? null,
    autonomy: p.autonomy,
    autonomyMode: p.autonomyMode,
    visionPath: p.visionPath,
    factoryLimits: p.factoryLimits,
    killSwitch: p.killSwitch,
    queueOnOverlap: p.queueOnOverlap ?? false,
    timezone: p.timezone,
    agentCiEnv: p.agentCiEnv,
    // Events written before the setting existed carry none: block, failing closed (#10).
    blockTrainingModels: p.blockTrainingModels ?? true,
    // Events written before group sharing existed carry none: take part in both stores.
    groupSharing: p.groupSharing ?? null,
    // Events written before the setting existed carry none: those projects run locally.
    executionBackend: p.execution?.backend ?? "local",
    pinned: p.pinned,
    sortOrder: p.sortOrder,
    github:
      p.kind === "github"
        ? p.github
        : p.kind === "local"
          ? ((p.azureDevOps ?? null) as unknown as NonNullable<ProjectRow["github"]>)
          : null,
    bitbucket: p.kind === "bitbucket" ? p.bitbucket : null,
    pendingGithub: p.kind === "local" ? (p.pendingGithub ?? null) : null,
    remoteWarning: p.remoteWarning ?? null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    archivedAt: p.archivedAt,
  };
}

export function rowToProject(r: ProjectRow): Project {
  const {
    github,
    bitbucket,
    pendingGithub,
    factoryLimits,
    remoteWarning,
    executionBackend,
    groupSharing,
    ...rest
  } = r;
  return Project.parse({
    ...rest,
    groupSharing: groupSharing ?? undefined,
    execution: { backend: executionBackend },
    factoryLimits: factoryLimits ?? undefined,
    ...(r.kind === "github" ? { github } : {}),
    ...(r.kind === "bitbucket" ? { bitbucket } : {}),
    ...(r.kind === "local" && pendingGithub ? { pendingGithub } : {}),
    ...(r.kind === "local" && github && AzureDevOpsRepo.safeParse(github).success
      ? { azureDevOps: AzureDevOpsRepo.parse(github) }
      : {}),
    ...(remoteWarning ? { remoteWarning } : {}),
  });
}

type GroupMemoryEntryRow = typeof projectGroupMemoryEntries.$inferSelect;

export function rowToGroupMemoryEntry(r: GroupMemoryEntryRow): GroupMemoryEntry {
  return GroupMemoryEntry.parse(r.entry);
}

/** Session columns only; `usage` and `startMeta` are written separately. */
export function sessionToRow(s: Session): Omit<SessionRow, "usage" | "startMeta"> {
  // Kept in `startMeta` (set once at creation), so the fork adds no column of its own.
  const { largeContext: _largeContext, ...columns } = s;
  return {
    ...columns,
    speed: s.speed ?? null,
    planMode: s.planMode ?? false,
    prWatch: s.prWatch ?? false,
    pinned: s.pinned ?? false,
    snoozedUntil: s.snoozedUntil ?? null,
    checks: s.checks ?? null,
    goal: s.goal ?? null,
    appTest: s.appTest ?? null,
    result: s.result ?? null,
    archivedAt: s.archivedAt ?? null,
    worktreeRemovedAt: s.worktreeRemovedAt ?? null,
    boxIdentity: s.boxIdentity ?? null,
    workspace: s.workspace ?? null,
    forkedFrom: s.forkedFrom ?? null,
    startError: s.startError ?? null,
    limited: s.limited ?? null,
    mcpServers: s.mcpServers ?? null,
  };
}

export function rowToSession(r: SessionRow): Session {
  return Session.parse({
    ...r,
    boxIdentity: r.boxIdentity ?? undefined,
    ...(r.startMeta?.largeContext ? { largeContext: true } : {}),
  });
}

export function inboxToRow(i: InboxItem): InboxRow {
  return { ...i, decision: i.decision ?? null, attempts: inboxAttempts(i) };
}

export function rowToInbox(r: InboxRow): InboxItem {
  return InboxItem.parse(r);
}

export function memoryToRow(e: MemoryEntry): MemoryRow {
  return {
    ...e,
    modelId: e.modelId ?? null,
    decidedAt: e.decidedAt ?? null,
    skillPath: e.skillPath ?? null,
  };
}

export function rowToMemory(r: MemoryRow): MemoryEntry {
  return MemoryEntry.parse(r);
}

export function automationToRow(a: Automation): AutomationRow {
  return {
    ...a,
    workKey: a.workKey ?? null,
    createdBy: a.createdBy ?? null,
    approvedAutonomy: a.approvedAutonomy ?? null,
  };
}

/** Automations may no longer ask for Unrestricted (#695): a level stored with it reads as Full. */
const atMostFull = (level: unknown) => (level === "unrestricted" ? "full" : level);

function storedAction(action: AutomationRow["action"]): unknown {
  const a = action as { autonomy?: unknown; policy?: { autonomy?: unknown } };
  if (a.autonomy === "unrestricted") return { ...a, autonomy: "full" };
  if (a.policy?.autonomy === "unrestricted")
    return { ...a, policy: { ...a.policy, autonomy: "full" } };
  return a;
}

export function rowToAutomation(r: AutomationRow): Automation {
  const { workKey, createdBy, approvedAutonomy, action, ...rest } = r;
  return Automation.parse({
    ...rest,
    action: storedAction(action),
    ...(workKey === null ? {} : { workKey }),
    ...(createdBy === null ? {} : { createdBy }),
    ...(approvedAutonomy === null ? {} : { approvedAutonomy: atMostFull(approvedAutonomy) }),
  });
}

export function runToRow(run: AutomationRun): RunRow {
  return { ...run, issueNumber: run.issueNumber ?? null };
}

export function rowToThread(r: typeof threads.$inferSelect): Thread {
  return r;
}

export function rowToTurn(r: typeof turns.$inferSelect): Turn {
  const { usage: _usage, ...turn } = r;
  return { ...turn, status: r.status as Turn["status"] };
}

export function rowToTurnRecord(r: typeof turns.$inferSelect): TurnRecord {
  return { ...r, status: r.status as Turn["status"] };
}

export function rowToItemRecord(r: typeof items.$inferSelect): ItemRecord {
  return {
    sessionId: r.sessionId,
    threadId: r.threadId,
    turnId: r.turnId,
    position: r.position,
    item: r.data,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function rowToArtifact(r: typeof artifacts.$inferSelect): Artifact {
  return Artifact.parse(r);
}
