import { z } from "zod";
import { Id, Timestamp } from "./common";
import { GroupSharing, GroupSharingPatch, GroupSkills } from "./group-sharing";
import { ProjectStatus } from "./orchestration";

// The sharing, skill and memory-entry contracts live in their own module (provider contracts
// use them too); re-exported here so the project-group surface stays one import.
export * from "./group-sharing";

import {
  SendOnceBatch,
  SendOncePart,
  SendOncePreview,
  SendOnceResultItem,
  SendOnceUnassigned,
} from "./send-once";

/**
 * Project groups (Control page, #34): the owner's own organisation of related projects.
 *
 * A group is a named, ordered list of project ids plus the views built from it. By itself it
 * changes nothing about how a project runs: no project, session, factory or automation field
 * reads a group, and adding or removing a project only edits the list — removing one deletes no
 * work, sessions or history in it. The one action a group drives is a cross-project change,
 * planned from the group and sent through the Send once tracking (#59): its preview is a Send
 * once preview scoped to the group and its sent batch carries the `groupId`.
 *
 * Sharing (upstream #596, reimplemented with this fork's data-policy gate) is the exception, and
 * it is opt-in: a group that turns on `sharing.skills` gives its `skills` to member projects'
 * agent sessions, and one that turns on `sharing.memory` lets member sessions read and stage its
 * reviewed memory entries. Both are off by default, a project can opt out of either, and group
 * content never overrides a project's model data policy (see `GroupMemoryEntry`).
 */

/** A group of projects: a name and the projects in it, in the owner's order, each at most once. */
export const ProjectGroup = z
  .object({
    id: Id,
    name: z.string().trim().min(1).max(120),
    /** What the group has in common, for the person reading the Control page. */
    description: z.string().max(2_000).nullable().default(null),
    projectIds: z.array(Id).max(500),
    sharing: GroupSharing,
    skills: GroupSkills.default([]),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .refine((g) => new Set(g.projectIds).size === g.projectIds.length, {
    message: "A project can be in a group only once",
  });
export type ProjectGroup = z.infer<typeof ProjectGroup>;

/**
 * `POST /api/orchestration/project-groups`. Duplicate project ids are kept once, in order.
 * Sharing, skills and description are optional; sharing starts off when not sent.
 */
export const CreateProjectGroupRequest = z.object({
  name: z.string().trim().min(1).max(120),
  projectIds: z.array(Id).max(500).default([]),
  description: z.string().max(2_000).nullable().optional(),
  sharing: GroupSharingPatch.optional(),
  skills: GroupSkills.optional(),
});
export type CreateProjectGroupRequest = z.infer<typeof CreateProjectGroupRequest>;

/**
 * `PATCH /api/orchestration/project-groups/:id`: rename the group, change its description, its
 * sharing switches or its skills. Only the fields sent change; sending none is refused.
 */
export const UpdateProjectGroupRequest = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2_000).nullable().optional(),
    sharing: GroupSharingPatch.optional(),
    skills: GroupSkills.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: "Send at least one field to change",
  });
export type UpdateProjectGroupRequest = z.infer<typeof UpdateProjectGroupRequest>;

/** `POST /api/orchestration/project-groups/:id/projects`: add one project (again: no change). */
export const AddProjectToGroupRequest = z.object({ projectId: Id });
export type AddProjectToGroupRequest = z.infer<typeof AddProjectToGroupRequest>;

/** `GET /api/orchestration/project-groups`: every group, in creation order. */
export const ProjectGroupsResponse = z.object({ groups: z.array(ProjectGroup) });
export type ProjectGroupsResponse = z.infer<typeof ProjectGroupsResponse>;

/** `DELETE /api/orchestration/project-groups/:id`: the group is gone; its projects are untouched. */
export const DeleteProjectGroupResponse = z.object({
  groupId: Id,
  deleted: z.literal(true),
});
export type DeleteProjectGroupResponse = z.infer<typeof DeleteProjectGroupResponse>;

/**
 * One project of a group as the Control page shows it: its status (running work, queued work,
 * scheduled runs, open inbox, recent outcomes, factory line) without opening the project.
 * `needsYouCount` is that status's open inbox count — the project's waiting-on-you items.
 * `status` is null only when the project no longer exists; an archived project keeps its
 * status and its `archivedAt`.
 */
export const ProjectGroupProjectStatus = z.object({
  projectId: Id,
  projectName: z.string(),
  archivedAt: Timestamp.nullable(),
  needsYouCount: z.int().nonnegative(),
  status: ProjectStatus.nullable(),
});
export type ProjectGroupProjectStatus = z.infer<typeof ProjectGroupProjectStatus>;

/**
 * `GET /api/orchestration/project-groups/:id/status`: the group's projects together, each with
 * its status and needs-you count, the totals across the group, and the cross-project changes
 * sent from this group (Send once batches carrying its id, newest first, statuses refreshed).
 * `workingCount` counts running and queued work across the group's projects.
 */
export const ProjectGroupStatus = z.object({
  group: ProjectGroup,
  projects: z.array(ProjectGroupProjectStatus),
  needsYouCount: z.int().nonnegative(),
  workingCount: z.int().nonnegative(),
  crossProjectBatches: z.array(SendOnceBatch),
});
export type ProjectGroupStatus = z.infer<typeof ProjectGroupStatus>;

/** `POST /api/orchestration/project-groups/:id/cross-project-change/preview`: one brief in. */
export const PreviewCrossProjectChangeRequest = z.object({
  brief: z.string().trim().min(1).max(200_000),
});
export type PreviewCrossProjectChangeRequest = z.infer<typeof PreviewCrossProjectChangeRequest>;

/**
 * The planned cross-project change: a Send once preview with one part per (active) project in
 * the group, in group order, each part carrying the brief. Editable like any Send once preview
 * before it is sent; sending it starts one tracked session per part.
 */
export const CrossProjectChangePreview = z.object({
  groupId: Id,
  groupName: z.string(),
  preview: SendOncePreview,
});
export type CrossProjectChangePreview = z.infer<typeof CrossProjectChangePreview>;

/**
 * `POST /api/orchestration/project-groups/:id/cross-project-change`: send the edited preview.
 * Every part's project must be in the group; a part whose project has since been archived is
 * reported unassigned instead of started, exactly as Send once reports it.
 */
export const CrossProjectChangeRequest = z.object({
  previewId: Id,
  parts: z.array(SendOncePart).min(1).max(100),
});
export type CrossProjectChangeRequest = z.infer<typeof CrossProjectChangeRequest>;

/** What sending a cross-project change did: the Send once batch its parts are tracked under. */
export const CrossProjectChangeResult = z.object({
  groupId: Id,
  previewId: Id,
  batchId: Id,
  items: z.array(SendOnceResultItem),
  unassigned: z.array(SendOnceUnassigned),
});
export type CrossProjectChangeResult = z.infer<typeof CrossProjectChangeResult>;
