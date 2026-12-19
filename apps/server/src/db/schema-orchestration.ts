import type {
  ConflictRecord,
  GroupMemoryEntry,
  Notice,
  ProjectGroup,
  SendOnceBatch,
} from "@codeden/contracts";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Orchestration projections (§8): typed notices, persisted conflicts, Send once batches and
 * project groups. Written in the same transaction as their events (`notice.created`,
 * `notice.delivered`, `conflict.created`, `send_once.sent`, `project_group.*`).
 */

const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();

export const notices = sqliteTable(
  "notices",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    target: text("target").notNull(),
    projectId: text("project_id"),
    sessionId: text("session_id"),
    notice: json<Notice>("notice").notNull(),
    createdAt: text("created_at").notNull(),
    deliveredAt: text("delivered_at"),
    /** Not delivered before this time (a scheduled wake-up); null: at once. */
    notBefore: text("not_before"),
  },
  (t) => [
    index("notices_target").on(t.target, t.projectId, t.deliveredAt),
    index("notices_created").on(t.createdAt),
  ],
);

/** Conflict details; the status lives on the `conflict` inbox item with the same id. */
export const conflicts = sqliteTable(
  "conflicts",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id"),
    record: json<ConflictRecord>("record").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("conflicts_project").on(t.projectId)],
);

/**
 * Per provider+model health (#80): whether a model is healthy, suspect or benched (and until
 * when), how many failures in a row it has had, and its last health probe. Written directly by
 * `ModelHealthStore` like `provider_backoffs`, so a restart keeps a bench instead of instantly
 * re-trying a dead endpoint. An empty `model` is the provider's default model.
 */
export const modelHealth = sqliteTable(
  "model_health",
  {
    provider: text("provider").notNull(),
    /** The model id; empty: the provider's default model. */
    model: text("model").notNull().default(""),
    /** `healthy`, `suspect` (failed, not yet benched) or `benched`. */
    state: text("state").notNull(),
    /** Until when a benched model is skipped; null when not benched. */
    benchedUntil: text("benched_until"),
    /** Failures in a row; only a real turn's success resets this. */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastFailureAt: text("last_failure_at"),
    lastProbeAt: text("last_probe_at"),
    /** The last probe's answer; null: never probed. */
    lastProbeOk: integer("last_probe_ok", { mode: "boolean" }),
    /** Why it was last benched or probed, in words ("endpoint unavailable", "usage limit"). */
    reason: text("reason").notNull().default(""),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.model] })],
);

/**
 * Send once batches: the parts of one sent instruction and the sessions they started. Their
 * live status is read from those sessions; the row is what survives a restart.
 */
export const sendOnceBatches = sqliteTable(
  "send_once_batches",
  {
    id: text("id").primaryKey(),
    originalText: text("original_text").notNull(),
    batch: json<SendOnceBatch>("batch").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("send_once_batches_created").on(t.createdAt)],
);

/**
 * Project groups (#34): a name, its project ids and, when the owner opts in, the skills and
 * memory it shares with them (#199). Nothing about a project reads this table on its own; a row
 * changing never touches projects, sessions or history.
 */
export const projectGroups = sqliteTable(
  "project_groups",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    group: json<ProjectGroup>("group").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("project_groups_created").on(t.createdAt)],
);

/**
 * A project group's shared memory entries (#199): each staged, shared or rejected entry, with
 * its source project and state as columns for filtering. The projection applies a write inside
 * the append transaction, so several projects' writes never lose one another.
 */
export const projectGroupMemoryEntries = sqliteTable(
  "project_group_memory_entries",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id").notNull(),
    sourceProjectId: text("source_project_id"),
    state: text("state", { enum: ["staged", "shared", "rejected"] }).notNull(),
    entry: json<GroupMemoryEntry>("entry").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("project_group_memory_group").on(t.groupId, t.state)],
);

/**
 * Owner decisions (#216): recorded once, followed by every session. A newer decision on the same
 * scope + normalized topic supersedes the older one; history is kept (rows are never deleted).
 * scopeKind 'global' applies to every project; 'project' applies to one projectId.
 */
export const decisions = sqliteTable(
  "decisions",
  {
    id: text("id").primaryKey(),
    scopeKind: text("scope_kind", { enum: ["global", "project"] }).notNull(),
    /** The project this decision applies to; null for global. */
    projectId: text("project_id"),
    /** The topic as the owner wrote it. */
    topic: text("topic").notNull(),
    /** Normalized topic key (see normalizeDecisionTopic) used for supersession. */
    topicKey: text("topic_key").notNull(),
    body: text("body").notNull(),
    createdBy: text("created_by").notNull().default("owner"),
    createdAt: text("created_at").notNull(),
    /** The decision this one replaced; null when it is the first for the topic. */
    supersedesId: text("supersedes_id"),
    status: text("status", { enum: ["active", "superseded"] })
      .notNull()
      .default("active"),
  },
  (t) => [
    index("decisions_scope_status").on(t.scopeKind, t.projectId, t.status),
    index("decisions_topic").on(t.scopeKind, t.projectId, t.topicKey, t.status),
  ],
);
