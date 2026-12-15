import type { ConflictRecord, Notice, ProjectGroup, SendOnceBatch } from "@codeden/contracts";
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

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
 * Project groups (#34): the owner's organisation only — a name and its project ids. Nothing
 * about a project reads this table; a row changing never touches projects, sessions or history.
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
