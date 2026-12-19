import type { EventOf } from "@codeden/contracts";
import { eq, inArray } from "drizzle-orm";
import {
  conflicts,
  notices,
  projectGroupMemoryEntries,
  projectGroups,
  sendOnceBatches,
} from "../../db/schema-orchestration";
import type { Tx } from "../../events/projection-db";

type OrchestrationEvent = EventOf<
  | "notice.created"
  | "notice.delivered"
  | "notice.returned"
  | "conflict.created"
  | "send_once.sent"
  | "project_group.created"
  | "project_group.updated"
  | "project_group.deleted"
  | "project_group.memory_entry_changed"
  | "project_group.memory_entry_deleted"
>;

/** Project orchestration events (§8) inside the append transaction, so they can be rebuilt. */
export function applyOrchestrationProjection(tx: Tx, e: OrchestrationEvent): void {
  switch (e.type) {
    case "notice.created": {
      const { notice } = e.payload;
      const row = {
        id: notice.id,
        type: notice.type,
        target: notice.target,
        projectId: notice.projectId,
        sessionId: notice.sessionId,
        notice,
        createdAt: notice.createdAt,
        deliveredAt: notice.deliveredAt,
        notBefore: notice.notBefore ?? null,
      };
      tx.insert(notices).values(row).onConflictDoUpdate({ target: notices.id, set: row }).run();
      return;
    }
    case "notice.delivered": {
      if (e.payload.noticeIds.length === 0) return;
      const rows = tx.select().from(notices).where(inArray(notices.id, e.payload.noticeIds)).all();
      for (const row of rows) {
        if (row.deliveredAt) continue;
        tx.update(notices)
          .set({ deliveredAt: e.payload.at, notice: { ...row.notice, deliveredAt: e.payload.at } })
          .where(eq(notices.id, row.id))
          .run();
      }
      return;
    }
    case "notice.returned": {
      if (e.payload.noticeIds.length === 0) return;
      const rows = tx.select().from(notices).where(inArray(notices.id, e.payload.noticeIds)).all();
      for (const row of rows) {
        if (!row.deliveredAt) continue;
        tx.update(notices)
          .set({ deliveredAt: null, notice: { ...row.notice, deliveredAt: null } })
          .where(eq(notices.id, row.id))
          .run();
      }
      return;
    }
    case "conflict.created": {
      const { conflict } = e.payload;
      tx.insert(conflicts)
        .values({
          id: conflict.id,
          projectId: conflict.projectId,
          record: conflict,
          createdAt: conflict.createdAt,
        })
        .onConflictDoNothing()
        .run();
      return;
    }
    case "send_once.sent": {
      const { batch } = e.payload;
      const row = {
        id: batch.id,
        originalText: batch.originalText,
        batch,
        createdAt: batch.createdAt,
      };
      tx.insert(sendOnceBatches)
        .values(row)
        .onConflictDoUpdate({ target: sendOnceBatches.id, set: row })
        .run();
      return;
    }
    case "project_group.created":
    case "project_group.updated": {
      const { group } = e.payload;
      const row = {
        id: group.id,
        name: group.name,
        group,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
      };
      tx.insert(projectGroups)
        .values(row)
        .onConflictDoUpdate({ target: projectGroups.id, set: row })
        .run();
      return;
    }
    case "project_group.deleted":
      // The group and its shared memory go: its projects, sessions and history are untouched.
      tx.delete(projectGroups).where(eq(projectGroups.id, e.payload.groupId)).run();
      tx.delete(projectGroupMemoryEntries)
        .where(eq(projectGroupMemoryEntries.groupId, e.payload.groupId))
        .run();
      return;
    case "project_group.memory_entry_changed": {
      const { entry } = e.payload;
      const row = {
        id: entry.id,
        groupId: entry.groupId,
        sourceProjectId: entry.sourceProjectId,
        state: entry.state,
        entry,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      };
      tx.insert(projectGroupMemoryEntries)
        .values(row)
        .onConflictDoUpdate({ target: projectGroupMemoryEntries.id, set: row })
        .run();
      return;
    }
    case "project_group.memory_entry_deleted":
      tx.delete(projectGroupMemoryEntries)
        .where(eq(projectGroupMemoryEntries.id, e.payload.entryId))
        .run();
      return;
  }
}
