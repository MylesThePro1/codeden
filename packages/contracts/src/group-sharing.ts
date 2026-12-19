import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * What a project group shares with its member projects (#199, upstream #596 reimplemented), and
 * the entries its memory is made of. Kept apart from the group entity itself so provider
 * contracts (a session's shared skill files) can use it without importing orchestration.
 */

/**
 * What a group shares with its member projects, both off by default: turning sharing on is the
 * owner's explicit choice for this group, and a project can still opt out (`ProjectGroupSharing`).
 */
export const GroupSharing = z
  .object({
    /** Member agent sessions get the group's skills in their own workspace. */
    skills: z.boolean().default(false),
    /** Member sessions can read the group's reviewed memory entries and stage new ones. */
    memory: z.boolean().default(false),
  })
  .prefault({});
export type GroupSharing = z.infer<typeof GroupSharing>;

/** A group sharing change as a request sends it: only the switches sent change. */
export const GroupSharingPatch = z.object({
  skills: z.boolean().optional(),
  memory: z.boolean().optional(),
});
export type GroupSharingPatch = z.infer<typeof GroupSharingPatch>;

/**
 * A project's own say over its groups' sharing, both on by default: a group opts in, and a
 * project that should not take part opts out per store without leaving the group (its
 * organisation, together view and cross-project changes are unaffected).
 */
export const ProjectGroupSharing = z
  .object({
    skills: z.boolean().default(true),
    memory: z.boolean().default(true),
  })
  .prefault({});
export type ProjectGroupSharing = z.infer<typeof ProjectGroupSharing>;

/** A patch of a project's opt-outs (`PATCH /api/projects/:id`): only the stores sent change. */
export const ProjectGroupSharingPatch = z.object({
  skills: z.boolean().optional(),
  memory: z.boolean().optional(),
});
export type ProjectGroupSharingPatch = z.infer<typeof ProjectGroupSharingPatch>;

/** A group skill's folder name: what the provider lists and the `/` menu offers. */
export const GroupSkillName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use lowercase letters, digits and hyphens (max 64)");
export type GroupSkillName = z.infer<typeof GroupSkillName>;

/**
 * A skill a group shares. It reaches member projects' agent sessions as a native skill file
 * (`<provider skill dir>/<name>/SKILL.md`, see `renderSkillFile`) unless the workspace already has
 * a skill of that name: the project's own wins.
 */
export const GroupSkill = z.object({
  name: GroupSkillName,
  /** When to use the skill; the provider shows it to the model to decide. */
  description: z.string().trim().min(1).max(1024),
  /** The instructions, Markdown, without front matter. */
  body: z.string().max(100_000),
});
export type GroupSkill = z.infer<typeof GroupSkill>;

/** A group's skills: at most 50, names unique. */
export const GroupSkills = z
  .array(GroupSkill)
  .max(50)
  .refine((skills) => new Set(skills.map((s) => s.name)).size === skills.length, {
    message: "Skill names must be unique within a group",
  });
export type GroupSkills = z.infer<typeof GroupSkills>;

/**
 * A skill file a session gets in its workspace (`SessionOptions.sharedSkills`): the folder name
 * and the whole `SKILL.md`, front matter included.
 */
export const SharedSkillFile = z.object({
  name: GroupSkillName,
  content: z.string().max(110_000),
});
export type SharedSkillFile = z.infer<typeof SharedSkillFile>;

/** A group skill as the provider's `SKILL.md`: front matter (name, description), then the body. */
export function renderSkillFile(skill: GroupSkill): SharedSkillFile {
  // A JSON string is a valid YAML double-quoted scalar, so any description survives.
  const front = `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n`;
  const body = skill.body.trim();
  return { name: skill.name, content: body ? `${front}\n${body}\n` : front };
}

// ------------------------------------------------------- shared memory entries

/** Shared (not staged or rejected) group memory is capped like project notes. */
export const GROUP_MEMORY_MAX_BYTES = 200_000;

/** What a shared memory entry remembers, as a memory flush's entries do (#84). */
export const GroupMemoryKind = z.enum(["decision", "fact", "open_thread", "file_pointer"]);
export type GroupMemoryKind = z.infer<typeof GroupMemoryKind>;

/**
 * Staged: written by a session, waiting for a person or the PM to review it. Shared: reviewed,
 * and what member sessions may read. Rejected: reviewed and dropped (kept in the log and the
 * table for the record, never read by a session).
 */
export const GroupMemoryState = z.enum(["staged", "shared", "rejected"]);
export type GroupMemoryState = z.infer<typeof GroupMemoryState>;

/** Who wrote an entry: a user (no session), or a project's PM or agent session. */
export const GroupMemoryWriterRole = z.enum(["user", "pm", "agent"]);
export type GroupMemoryWriterRole = z.infer<typeof GroupMemoryWriterRole>;

/**
 * One group memory entry. Entries are the unit of sharing (upstream #596 shares one Markdown
 * blob): each is visible and editable before it is shared, and each names its source project, so
 * a reader's model data policy can be checked per entry at injection time (#45/#81/#94) instead
 * of trusting the group as a whole.
 */
export const GroupMemoryEntry = z.object({
  id: Id,
  groupId: Id,
  kind: GroupMemoryKind,
  text: z.string().min(1).max(4_000),
  state: GroupMemoryState,
  /** The project whose session wrote it; null for a write by the user. */
  sourceProjectId: Id.nullable(),
  sourceSessionId: Id.nullable(),
  sourceRole: GroupMemoryWriterRole,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** When it was shared or rejected; null while staged. */
  decidedAt: Timestamp.nullable(),
});
export type GroupMemoryEntry = z.infer<typeof GroupMemoryEntry>;

/** `GET /api/orchestration/project-groups/:id/memory`: the group's entries, newest last. */
export const GroupMemoryEntriesResponse = z.object({ entries: z.array(GroupMemoryEntry) });
export type GroupMemoryEntriesResponse = z.infer<typeof GroupMemoryEntriesResponse>;

/**
 * `POST /api/orchestration/project-groups/:id/memory`: stage an entry. A session names its own
 * group when its project is in several; the server checks it is a member.
 */
export const StageGroupMemoryRequest = z.object({
  kind: GroupMemoryKind.default("fact"),
  text: z.string().trim().min(1).max(4_000),
  groupId: Id.optional(),
});
export type StageGroupMemoryRequest = z.infer<typeof StageGroupMemoryRequest>;

/** `PATCH /api/orchestration/project-groups/:id/memory/:entryId`: edit a staged entry. */
export const UpdateGroupMemoryEntryRequest = z.object({
  text: z.string().trim().min(1).max(4_000),
});
export type UpdateGroupMemoryEntryRequest = z.infer<typeof UpdateGroupMemoryEntryRequest>;

/** `POST /api/orchestration/project-groups/:id/memory/:entryId/decide`: share it or reject it. */
export const DecideGroupMemoryEntryRequest = z.object({
  decision: z.enum(["share", "reject"]),
});
export type DecideGroupMemoryEntryRequest = z.infer<typeof DecideGroupMemoryEntryRequest>;

/** `DELETE /api/orchestration/project-groups/:id/memory/:entryId`: the entry is gone. */
export const DeleteGroupMemoryEntryResponse = z.object({
  groupId: Id,
  entryId: Id,
  deleted: z.literal(true),
});
export type DeleteGroupMemoryEntryResponse = z.infer<typeof DeleteGroupMemoryEntryResponse>;
