import { randomUUID } from "node:crypto";
import type {
  CrossProjectChangePreview,
  CrossProjectChangeResult,
  DeleteProjectGroupResponse,
  ProjectGroup,
  ProjectGroupStatus,
  ProjectStatus,
  SendOncePart,
} from "@codeden/contracts";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { projectGroups } from "../../db/schema-orchestration";
import type { EventStore } from "../../events/store";
import { badRequest, conflict, notFound } from "../errors";
import type { ProjectService } from "../projects/project-service";
import type { SendOnceService } from "./send-once";

export interface ProjectGroupsDeps {
  db: Db;
  store: EventStore;
  projects: ProjectService;
  sendOnce: SendOnceService;
  /** One project's status (the orchestrator's per-project view), for the group's together view. */
  statusFor: (projectId: string) => ProjectStatus;
}

/**
 * Project groups (#34): the owner's organisation of related projects — create, rename and
 * add/remove projects, show the group's projects together, and plan a cross-project change
 * from the group. A group is stored only as its own events and projection: no project,
 * session, factory or automation reads it, so grouping changes nothing about how a project
 * runs, and removing a project from a group deletes no work, sessions or history in it.
 * A cross-project change reuses Send once exactly: its preview is a Send once preview scoped
 * to the group and sending starts one tracked session per part, followed via the batch.
 */
export class ProjectGroupsService {
  constructor(private readonly deps: ProjectGroupsDeps) {}

  /** Every group, oldest first. */
  list(): ProjectGroup[] {
    const rows = this.deps.db.select().from(projectGroups).all();
    rows.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return rows.map((r) => r.group);
  }

  get(id: string): ProjectGroup {
    const row = this.deps.db.select().from(projectGroups).where(eq(projectGroups.id, id)).get();
    if (!row) throw notFound("Group not found", "group_not_found");
    return row.group;
  }

  create(name: string, projectIds: string[]): ProjectGroup {
    const clean = name.trim();
    this.assertNameFree(clean);
    const ids = [...new Set(projectIds)];
    for (const projectId of ids) this.requireActiveProject(projectId);
    const now = new Date().toISOString();
    const group: ProjectGroup = {
      id: `pg_${randomUUID()}`,
      name: clean,
      projectIds: ids,
      createdAt: now,
      updatedAt: now,
    };
    this.deps.store.append([
      { sessionId: null, type: "project_group.created", payload: { group } },
    ]);
    return group;
  }

  /** Rename a group. Renaming to the name it already has changes nothing. */
  rename(id: string, name: string): ProjectGroup {
    const current = this.get(id);
    const clean = name.trim();
    if (clean === current.name) return current;
    this.assertNameFree(clean, id);
    const group: ProjectGroup = { ...current, name: clean, updatedAt: new Date().toISOString() };
    this.deps.store.append([
      { sessionId: null, type: "project_group.updated", payload: { group } },
    ]);
    return group;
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
   * Removing a project that is not in the group changes nothing.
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
   * followed until done via its batch. Every part's project must be in this group; a part
   * whose project has since been archived is reported unassigned, as Send once reports it.
   */
  async sendCrossProject(
    id: string,
    previewId: string,
    parts: SendOncePart[],
  ): Promise<CrossProjectChangeResult> {
    const group = this.get(id);
    const member = new Set(group.projectIds);
    for (const part of parts) {
      if (part.projectId && !member.has(part.projectId)) {
        throw badRequest("A part's project is not in this group", "project_not_in_group");
      }
    }
    const result = await this.deps.sendOnce.send(previewId, parts, id);
    return {
      groupId: id,
      previewId,
      batchId: result.batchId,
      items: result.items,
      unassigned: result.unassigned,
    };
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
}
