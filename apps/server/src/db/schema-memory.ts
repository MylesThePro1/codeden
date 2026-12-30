import type { MemoryEntryKind, MemoryEntryState, ModelDataPolicy } from "@codeden/contracts";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Staged/durable project memory (#84), projected from `memory.entry` events: one row per entry,
 * upserted in the same transaction as its event (like `inbox_items`).
 */
export const memoryEntries = sqliteTable(
  "memory_entries",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    kind: text("kind").$type<MemoryEntryKind>().notNull(),
    text: text("text").notNull(),
    state: text("state").$type<MemoryEntryState>().notNull(),
    sourceSessionId: text("source_session_id").notNull(),
    sourceTurnIds: text("source_turn_ids", { mode: "json" }).$type<string[]>().notNull(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id"),
    dataPolicy: text("data_policy", { mode: "json" }).$type<ModelDataPolicy>().notNull(),
    inputChars: integer("input_chars").notNull().default(0),
    outputChars: integer("output_chars").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    decidedAt: text("decided_at"),
    skillPath: text("skill_path"),
  },
  (t) => [
    index("memory_project_state").on(t.projectId, t.state),
    index("memory_created").on(t.createdAt),
  ],
);
