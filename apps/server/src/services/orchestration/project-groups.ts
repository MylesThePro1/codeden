import { randomUUID } from "node:crypto";
import {
  type CreateProjectGroupRequest,
  type CrossProjectChangePreview,
  type CrossProjectChangeResult,
  type DeleteGroupMemoryEntryResponse,
  type DeleteProjectGroupResponse,
  GROUP_MEMORY_MAX_BYTES,
  type GroupMemoryEntry,
  type GroupMemoryKind,
  type GroupMemoryWriterRole,
  type Project,
  ProjectGroup,
  type ProjectGroupStatus,
  type ProjectStatus,
  redactAndCount,
  renderSkillFile,
  type SendOncePart,
  type SharedSkillFile,
  type UpdateProjectGroupRequest,
} from "@codeden/contracts";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { rowToGroupMemoryEntry } from "../../db/rows";
import { projectGroupMemoryEntries, projectGroups } from "../../db/schema-orchestration";
import type { EventStore } from "../../events/store";
import { badRequest, conflict, notFound, ServiceError } from "../errors";
import type { ProjectService } from "../projects/project-service";
import type { SendOnceService } from "./send-once";

export interface ProjectGroupsDeps {
  db: Db;
  store: EventStore;
  projects: ProjectService;
  sendOnce: SendOnceService;
  /** One project's status (the orchestrator's per-project view), for the group's together view. */
  statusFor: (projectId: string) => ProjectStatus;
  /** Server log for a may-train share under a project's #81 opt-in (identifiers only, #199). */
  log?: (message: string) => void;
}

/** What a project's session may read from its group memory, and what policy withheld. */
export interface GroupMemoryRead {
  group: ProjectGroup;
  entries: GroupMemoryEntry[];
  /** Shared entries the caller's model may not see (data policy or the source's opt-out). */
  withheld: number;
  /**
   * A may-train model asked while at least one shared entry's source blocks it: no shared entry
   * is shown, because a shared store can carry one project's content in another's entry (a PM
   * summary, say), so the strictest source policy governs the whole store for such a model.
   */
  policyBlocked: boolean;
}

/** A write to a group's memory: from a project's PM/agent session, or the user (no project). */
export interface GroupMemoryWrite {
  projectId: string | null;
  sessionId: string | null;
  role: GroupMemoryWriterRole;
  /** The group named by the caller; omitted when the project is in only one sharing group. */
  groupId?: string;
  kind: GroupMemoryKind;
  text: string;
}

/**
 * Project groups (#34): the owner's organisation of related projects — create, rename and
 * add/remove projects, show the group's projects together, and plan a cross-project change
 * from the group. A group is stored only as its own events and projection: no project,
 * session, factory or automation reads it on its own, so grouping changes nothing about how a
 * project runs, and removing a project from a group deletes no work, sessions or history in it.
 * A cross-project change reuses Send once exactly: its preview is a Send once preview scoped
 * to the group and sending starts one tracked session per part, followed via the batch.
 *
 * Sharing (#199, upstream #596 reimplemented) is the opt-in exception: a group with
 * `sharing.skills` gives its skills to member agent sessions, and one with `sharing.memory`
 * lets member sessions read reviewed entries and stage new ones. Both are off by default, a
 * project can opt out per store (`Project.groupSharing`), and memory is shared entry by entry:
 * a staged entry is visible and editable before it is shared, each names its source project,
 * and a read consults the caller's current model data policy against each source project's
 * current training block (#45/#81/#94) instead of trusting the group as a whole.
 */
export class ProjectGroupsService {
  constructor(private readonly deps: ProjectGroupsDeps) {}

  /** Every group, oldest first. */
  list(): ProjectGroup[] {
    const rows = this.deps.db.select().from(projectGroups).all();
    rows.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    // Parsed on the way out: a group written before sharing existed gets its defaults.
    return rows.map((r) => ProjectGroup.parse(r.group));
  }

  get(id: string): ProjectGroup {
    const row = this.deps.db.select().from(projectGroups).where(eq(projectGroups.id, id)).get();
    if (!row) throw notFound("Group not found", "group_not_found");
    return ProjectGroup.parse(row.group);
  }

  /** The groups a project is in, oldest first. Empty when it is in none. */
  groupsOf(projectId: string): ProjectGroup[] {
    return this.list().filter((g) => g.projectIds.includes(projectId));
  }

  create(req: CreateProjectGroupRequest): ProjectGroup {
    const clean = req.name.trim();
    this.assertNameFree(clean);
    const ids = [...new Set(req.projectIds)];
    for (const projectId of ids) this.requireActiveProject(projectId);
    const now = new Date().toISOString();
    const group: ProjectGroup = {
      id: `pg_${randomUUID()}`,
      name: clean,
      description: req.description ?? null,
      projectIds: ids,
      sharing: { skills: false, memory: false, ...req.sharing },
      skills: req.skills ?? [],
      createdAt: now,
      updatedAt: now,
    };
    this.deps.store.append([
      { sessionId: null, type: "project_group.created", payload: { group } },
    ]);
    return group;
  }

  /**
   * Change a group: its name, description, sharing switches or skills. Only the fields sent
   * change. Sharing changes reach sessions opened from now on; a running session keeps what it
   * opened with.
   */
  update(id: string, patch: UpdateProjectGroupRequest): ProjectGroup {
    const current = this.get(id);
    const name = patch.name !== undefined ? patch.name.trim() : current.name;
    if (name !== current.name) this.assertNameFree(name, id);
    const next: ProjectGroup = {
      ...current,
      name,
      description: patch.description !== undefined ? patch.description : current.description,
      sharing: { ...current.sharing, ...patch.sharing },
      skills: patch.skills ?? current.skills,
      updatedAt: new Date().toISOString(),
    };
    const unchanged =
      next.name === current.name &&
      next.description === current.description &&
      next.sharing.skills === current.sharing.skills &&
      next.sharing.memory === current.sharing.memory &&
      JSON.stringify(next.skills) === JSON.stringify(current.skills);
    if (unchanged) return current;
    this.deps.store.append([
      { sessionId: null, type: "project_group.updated", payload: { group: next } },
    ]);
    return next;
  }

  /** Rename a group. Renaming to the name it already has changes nothing. */
  rename(id: string, name: string): ProjectGroup {
    return this.update(id, { name });
  }

  /** Add a project to a group. Adding one already in the group changes nothing. */
  addProject(id: string, projectId: string): ProjectGroup {
    const current = this.get(id);
    this.requireActiveProject(projectId);
    if (current.projectIds.includes(projectId)) return current;
    const group: ProjectGroup = {
      ...current,
      projectIds: [...current.projectIds, projectId],
      updatedAt: new Date().toISOString(),
    };
    this.deps.store.append([
      { sessionId: null, type: "project_group.updated", payload: { group } },
    ]);
    return group;
  }

  /**
   * Remove a project from a group — organisation only. The project, its sessions, worktrees
   * and history stay exactly as they are; the only event written is the group's own update.
   * Removing a project that is not in the group changes nothing. Its staged entries stay in the
   * group's memory table for the record but are no longer read by anyone.
   */
  removeProject(id: string, projectId: string): ProjectGroup {
    const current = this.get(id);
    if (!current.projectIds.includes(projectId)) return current;
    const group: ProjectGroup = {
      ...current,
      projectIds: current.projectIds.filter((p) => p !== projectId),
      updatedAt: new Date().toISOString(),
    };
    this.deps.store.append([
      { sessionId: null, type: "project_group.updated", payload: { group } },
    ]);
    return group;
  }

  /** Delete the group itself. Its projects, their work and history are untouched. */
  deleteGroup(id: string): DeleteProjectGroupResponse {
    this.get(id);
    this.deps.store.append([
      { sessionId: null, type: "project_group.deleted", payload: { groupId: id } },
    ]);
    return { groupId: id, deleted: true };
  }

  /**
   * The group's projects together: each project's status and needs-you count (its open inbox)
   * without opening the project, the totals, and the cross-project changes sent from the
   * group. A project archived since it joined keeps its place and status, marked archived.
   */
  status(id: string): ProjectGroupStatus {
    const group = this.get(id);
    const projects = new Map(
      this.deps.projects.list({ includeArchived: true }).map((p) => [p.id, p]),
    );
    const entries = group.projectIds.map((projectId) => {
      const project = projects.get(projectId);
      if (!project) {
        return {
          projectId,
          projectName: projectId,
          archivedAt: null,
          needsYouCount: 0,
          status: null,
        };
      }
      const status = this.deps.statusFor(project.id);
      return {
        projectId,
        projectName: project.name,
        archivedAt: project.archivedAt,
        needsYouCount: status.inbox.open,
        status,
      };
    });
    return {
      group,
      projects: entries,
      needsYouCount: entries.reduce((n, e) => n + e.needsYouCount, 0),
      workingCount: entries.reduce(
        (n, e) => n + (e.status ? e.status.running.length + e.status.queued.length : 0),
        0,
      ),
      crossProjectBatches: this.deps.sendOnce.listForGroup(id),
    };
  }

  // ------------------------------------------------------------- shared skills

  /**
   * The skill files a project's agent session gets from its groups (#199): every group skill
   * of a group that shares skills, when the project has not opted out, deduplicated by name
   * (the first group's wins; a project's own skill of that name wins in the runner).
   *
   * The data policy is a hard gate here, at delivery time, with the model's label as it is
   * now: a may-train model in a project that blocks may-train models gets nothing, and one
   * under the project's explicit #81 opt-in gets them with an audit log line. The project's
   * opt-in never overrides another project's policy, which governs memory entries below.
   */
  sharedSkillsFor(projectId: string | null, opts: { modelMayTrain: boolean }): SharedSkillFile[] {
    if (!projectId) return [];
    const project = this.projectOrNull(projectId);
    if (!project?.groupSharing.skills) return [];
    if (opts.modelMayTrain && project.blockTrainingModels) return [];
    const seen = new Set<string>();
    const files: SharedSkillFile[] = [];
    for (const group of this.groupsOf(projectId)) {
      if (!group.sharing.skills) continue;
      for (const skill of group.skills) {
        if (seen.has(skill.name)) continue;
        seen.add(skill.name);
        files.push(renderSkillFile(skill));
      }
    }
    const kept = files.slice(0, 50);
    if (kept.length > 0 && opts.modelMayTrain) {
      this.deps.log?.(
        `group skills shared to a may-train model under the project's open/free-models opt-in (#199): project=${project.name} (${project.id}) skills=[${kept.map((f) => f.name).join(", ")}]`,
      );
    }
    return kept;
  }

  // ------------------------------------------------------------- shared memory

  /**
   * The entries a session may read from its group's memory (#199): shared entries whose source
   * project's policy allows this model, plus the session's own staged entries (marked staged).
   * Never another project's staged entry. `withheld` counts what policy or an opt-out kept back,
   * without saying what. For a may-train model, one blocked source entry withholds the whole
   * shared store (`policyBlocked`): a shared entry can carry another project's content.
   */
  readMemoryFor(
    projectId: string,
    sessionId: string | null,
    opts: { modelMayTrain: boolean; groupId?: string },
  ): GroupMemoryRead {
    const group = this.memoryGroupFor(projectId, opts.groupId);
    const all = this.entriesOf(group.id);
    const staged =
      sessionId === null
        ? []
        : all.filter((e) => e.state === "staged" && e.sourceSessionId === sessionId);
    const shared = all.filter((e) => e.state === "shared");
    // The reader's own project first: a may-train model never gets shared memory from a
    // project that blocks it, even if such a session existed by another path.
    const readerBlocks = opts.modelMayTrain && this.requireProject(projectId).blockTrainingModels;
    const allowed = readerBlocks
      ? []
      : shared.filter((e) => this.entryAllowed(e, opts.modelMayTrain));
    const disallowed = shared.length - allowed.length;
    const policyBlocked = opts.modelMayTrain && disallowed > 0;
    // When the store is withheld as a whole, every shared entry counts as withheld.
    const withheld = policyBlocked ? shared.length : disallowed;
    if (policyBlocked) {
      this.deps.log?.(
        `group memory withheld from a may-train model (#199): group=${group.id} shared=${shared.length} blocked=${disallowed}`,
      );
    } else if (opts.modelMayTrain && allowed.length > 0) {
      this.deps.log?.(
        `group memory shared to a may-train model under its source projects' open/free-models opt-in (#199): group=${group.id} entries=${allowed.length}`,
      );
    }
    return {
      group,
      entries: [...(policyBlocked ? [] : allowed), ...staged],
      withheld,
      policyBlocked,
    };
  }

  /**
   * The group the memory prompt names for a project: the first of its groups that shares memory
   * when the project has not opted out; null when there is none. The tools resolve which group
   * a call means (and refuse an unnamed ambiguous one).
   */
  promptMemoryGroup(projectId: string): ProjectGroup | null {
    const project = this.projectOrNull(projectId);
    if (!project?.groupSharing.memory) return null;
    return this.groupsOf(projectId).find((g) => g.sharing.memory) ?? null;
  }

  /** Whether a project takes part in any group's shared memory (the memory tools' availability). */
  sharesMemory(projectId: string): boolean {
    const project = this.projectOrNull(projectId);
    return Boolean(
      project?.groupSharing.memory && this.groupsOf(projectId).some((g) => g.sharing.memory),
    );
  }

  /** A group's entries for the owner's page (every state, newest last). */
  listMemory(groupId: string): GroupMemoryEntry[] {
    this.get(groupId);
    return this.entriesOf(groupId);
  }

  /**
   * Stage an entry for review. Agents and PMs stage from their project's session; the user
   * stages from the group page (no project). Secret-looking values are masked before the text
   * is stored, because the event log keeps every write.
   */
  stageMemory(write: GroupMemoryWrite): GroupMemoryEntry {
    const groupId =
      write.groupId ?? (write.projectId ? this.memoryGroupFor(write.projectId).id : undefined);
    if (!groupId) throw badRequest("A group memory write needs a group", "group_required");
    const group = this.get(groupId);
    if (!group.sharing.memory) {
      throw conflict(`“${group.name}” does not share its memory`, "group_sharing_off");
    }
    if (write.projectId) {
      const project = this.requireProject(write.projectId);
      if (!project.groupSharing.memory) {
        throw conflict(
          `${project.name} opted out of its groups' shared memory`,
          "group_sharing_off",
        );
      }
      if (!group.projectIds.includes(project.id)) {
        throw notFound(`${project.name} is not in “${group.name}”`, "project_not_in_group");
      }
    }
    const text = redactAndCount(write.text).text.trim();
    if (!text) throw badRequest("The entry is empty after masking secrets", "empty_memory_entry");
    const now = new Date().toISOString();
    const entry: GroupMemoryEntry = {
      id: `gme_${randomUUID()}`,
      groupId,
      kind: write.kind,
      text,
      state: "staged",
      sourceProjectId: write.projectId,
      sourceSessionId: write.sessionId,
      sourceRole: write.role,
      createdAt: now,
      updatedAt: now,
      decidedAt: null,
    };
    this.deps.store.append([
      { sessionId: null, type: "project_group.memory_entry_changed", payload: { entry } },
    ]);
    return entry;
  }

  /** Edit a staged entry's text before deciding it. */
  updateMemoryEntry(groupId: string, entryId: string, text: string): GroupMemoryEntry {
    const entry = this.memoryEntry(groupId, entryId);
    if (entry.state !== "staged") {
      throw conflict("Only a staged entry can be edited", "memory_entry_not_staged");
    }
    const clean = redactAndCount(text).text.trim();
    if (!clean) throw badRequest("The entry is empty after masking secrets", "empty_memory_entry");
    const next: GroupMemoryEntry = {
      ...entry,
      text: clean,
      updatedAt: new Date().toISOString(),
    };
    this.deps.store.append([
      { sessionId: null, type: "project_group.memory_entry_changed", payload: { entry: next } },
    ]);
    return next;
  }

  /** Share a staged entry with the group, or reject it. A decided entry is not decided again. */
  decideMemoryEntry(
    groupId: string,
    entryId: string,
    decision: "share" | "reject",
  ): GroupMemoryEntry {
    const entry = this.memoryEntry(groupId, entryId);
    if (entry.state !== "staged") {
      throw conflict(`This entry is already ${entry.state}`, "memory_entry_decided");
    }
    if (decision === "share") {
      const size = this.sharedBytes(groupId) + Buffer.byteLength(entry.text, "utf8");
      if (size > GROUP_MEMORY_MAX_BYTES) {
        throw new ServiceError(413, "memory_too_large", "Group memory is limited to 200 KB");
      }
    }
    const now = new Date().toISOString();
    const next: GroupMemoryEntry = {
      ...entry,
      state: decision === "share" ? "shared" : "rejected",
      decidedAt: now,
      updatedAt: now,
    };
    this.deps.store.append([
      { sessionId: null, type: "project_group.memory_entry_changed", payload: { entry: next } },
    ]);
    return next;
  }

  /** Delete one entry (owner action). */
  deleteMemoryEntry(groupId: string, entryId: string): DeleteGroupMemoryEntryResponse {
    this.memoryEntry(groupId, entryId);
    this.deps.store.append([
      {
        sessionId: null,
        type: "project_group.memory_entry_deleted",
        payload: { groupId, entryId },
      },
    ]);
    return { groupId, entryId, deleted: true };
  }

  /**
   * The group a session's memory tools work on: the named one (a member project), or the only
   * one of the project's groups that shares memory. Refuses when the project opted out, is in
   * none, or is in several and named none.
   */
  memoryGroupFor(projectId: string, groupId?: string): ProjectGroup {
    const project = this.requireProject(projectId);
    if (!project.groupSharing.memory) {
      throw conflict(`${project.name} opted out of its groups' shared memory`, "group_sharing_off");
    }
    const candidates = this.groupsOf(projectId).filter((g) => g.sharing.memory);
    if (groupId !== undefined) {
      const group = candidates.find((g) => g.id === groupId);
      if (!group) {
        throw notFound(
          `${project.name} is not in a group that shares memory with id ${groupId}`,
          "group_not_found",
        );
      }
      return group;
    }
    if (candidates.length === 0) {
      throw notFound(`${project.name} is in no group that shares memory`, "no_group_memory");
    }
    if (candidates.length > 1) {
      throw badRequest(
        `${project.name} is in several groups that share memory: name the group`,
        "group_ambiguous",
      );
    }
    const only = candidates[0];
    if (!only)
      throw notFound(`${project.name} is in no group that shares memory`, "no_group_memory");
    return only;
  }

  /**
   * Whether one shared entry may reach a model: its source project must still take part
   * (`groupSharing.memory`) and, for a may-train model, must not block may-train models.
   * Unknown or deleted sources fail closed. `readMemoryFor` logs the may-train outcome once.
   */
  private entryAllowed(entry: GroupMemoryEntry, modelMayTrain: boolean): boolean {
    if (entry.sourceProjectId === null) return true;
    const source = this.projectOrNull(entry.sourceProjectId);
    if (!source?.groupSharing.memory) return false;
    return !modelMayTrain || !source.blockTrainingModels;
  }

  private entriesOf(groupId: string): GroupMemoryEntry[] {
    return this.deps.db
      .select()
      .from(projectGroupMemoryEntries)
      .where(eq(projectGroupMemoryEntries.groupId, groupId))
      .all()
      .map(rowToGroupMemoryEntry)
      .sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }

  private memoryEntry(groupId: string, entryId: string): GroupMemoryEntry {
    this.get(groupId);
    const row = this.deps.db
      .select()
      .from(projectGroupMemoryEntries)
      .where(eq(projectGroupMemoryEntries.id, entryId))
      .get();
    if (!row || row.groupId !== groupId) {
      throw notFound("Memory entry not found", "memory_entry_not_found");
    }
    return rowToGroupMemoryEntry(row);
  }

  private sharedBytes(groupId: string): number {
    return this.entriesOf(groupId)
      .filter((e) => e.state === "shared")
      .reduce((n, e) => n + Buffer.byteLength(e.text, "utf8"), 0);
  }

  private projectOrNull(id: string): Project | null {
    return this.deps.projects.list({ includeArchived: true }).find((p) => p.id === id) ?? null;
  }

  private requireProject(id: string): Project {
    const project = this.projectOrNull(id);
    if (!project) throw notFound(`Project ${id} not found`, "project_not_found");
    return project;
  }

  /** The project must exist and not be archived; an unknown id is the projects' own 404. */
  private requireActiveProject(projectId: string) {
    const project = this.deps.projects.get(projectId);
    if (project.archivedAt) {
      throw badRequest(`${project.name} is archived`, "project_archived");
    }
    return project;
  }

  /** Group names are unique (ignoring case and surrounding space), so the list reads clearly. */
  private assertNameFree(name: string, exceptId?: string): void {
    const clash = this.list().some(
      (g) => g.id !== exceptId && g.name.toLowerCase() === name.toLowerCase(),
    );
    if (clash) throw conflict(`A group named “${name}” already exists`, "group_name_exists");
  }

  // --------------------------------------------------- cross-project changes

  /**
   * Plan a cross-project change: one brief in, one part per active project in the group out
   * (archived projects keep their place in the group but get no part). The preview is a Send
   * once preview carrying this group's id; its parts can be edited before sending.
   */
  previewCrossProject(id: string, brief: string): CrossProjectChangePreview {
    const group = this.get(id);
    const active = group.projectIds.flatMap((projectId) => {
      const project = this.deps.projects
        .list({ includeArchived: true })
        .find((p) => p.id === projectId);
      return project && !project.archivedAt ? [{ id: project.id, name: project.name }] : [];
    });
    if (active.length > 100) {
      throw badRequest(
        "A cross-project change sends to at most 100 projects at once",
        "group_too_large",
      );
    }
    const preview = this.deps.sendOnce.previewForProjects(brief, active, id);
    return { groupId: id, groupName: group.name, preview };
  }

  /**
   * Send a planned cross-project change through Send once: one tracked session per part, each
   * followed until done via its batch. Group membership is enforced by `SendOnceService.send`
   * for both send paths; a part whose project has since been archived is reported unassigned,
   * as Send once reports it.
   */
  async sendCrossProject(
    id: string,
    previewId: string,
    parts: SendOncePart[],
  ): Promise<CrossProjectChangeResult> {
    this.get(id);
    const result = await this.deps.sendOnce.send(previewId, parts, id);
    return {
      groupId: id,
      previewId,
      batchId: result.batchId,
      items: result.items,
      unassigned: result.unassigned,
    };
  }
}
