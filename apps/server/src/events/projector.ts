import type { EventEnvelope, NewEvent } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import {
  automationToRow,
  inboxToRow,
  memoryToRow,
  projectToRow,
  runToRow,
  sessionToRow,
} from "../db/rows";
import {
  appTestRuns,
  artifacts,
  automationRuns,
  automations,
  inboxItems,
  memoryEntries,
  projects,
  sessions,
} from "../db/schema";
import { applyFactoryProjection } from "../services/factory/projection";
import { applyTutorialProjection } from "../services/factory/tutorial/store";
import {
  applyGithubProjection,
  githubRepoChanged,
  resetGithubProjection,
} from "../services/github/projection";
import { applyLocalWorkProjection } from "../services/local-work/projection";
import { applyOrchestrationProjection } from "../services/orchestration/projection";
import { indexUnfinishedItems } from "../services/search/index-writer";
import { applyTechDebtProjection, resetTechDebtProjection } from "../services/tech-debt/projection";
import { applyEstimatedUsage, applyTurnLedger, applyUsageReport } from "../services/usage/ledger";
import { applyMutations, DbProjectionReader, derivedEvents, type Tx } from "./projection-db";
import { reduceAgentEvent } from "./reducer/agent";
import { applyRunnerProjection } from "./runner-projection";
import { applyWorkbenchProjection } from "./workbench-projection";

export type { Tx } from "./projection-db";
export { applyDelta } from "./reducer/items";

/**
 * Update projections for one stored event, inside the append transaction (§6), so
 * projections can always be rebuilt by replaying the log through this function.
 *
 * Agent events go through the pure reducer; the session and inbox changes it produces are
 * returned as derived domain events (`session.updated`, `inbox.*`), which the store appends
 * right after in the same transaction. Domain events never derive further events.
 */
export function applyProjection(tx: Tx, e: EventEnvelope): NewEvent[] {
  switch (e.type) {
    case "project.created":
    case "project.updated": {
      const { project } = e.payload;
      const before = tx
        .select({ github: projects.github })
        .from(projects)
        .where(eq(projects.id, project.id))
        .get();
      // Another repository behind the project: its old issues and PRs don't belong to it.
      if (githubRepoChanged(before, project)) {
        resetGithubProjection(tx, project.id);
        resetTechDebtProjection(tx, project.id);
      }
      const row = projectToRow(project);
      tx.insert(projects).values(row).onConflictDoUpdate({ target: projects.id, set: row }).run();
      return [];
    }
    case "project.archived":
      tx.update(projects)
        .set({ archivedAt: e.ts, updatedAt: e.ts })
        .where(eq(projects.id, e.payload.projectId))
        .run();
      return [];
    case "projects.reordered":
      e.payload.projectIds.forEach((id, index) => {
        tx.update(projects).set({ sortOrder: index }).where(eq(projects.id, id)).run();
      });
      return [];
    case "session.created":
    case "session.updated": {
      const row = sessionToRow(e.payload.session);
      tx.insert(sessions).values(row).onConflictDoUpdate({ target: sessions.id, set: row }).run();
      return [];
    }
    case "memory.entry": {
      const row = memoryToRow(e.payload.entry);
      tx.insert(memoryEntries)
        .values(row)
        .onConflictDoUpdate({ target: memoryEntries.id, set: row })
        .run();
      return [];
    }
    case "inbox.created":
    case "inbox.updated": {
      const row = inboxToRow(e.payload.item);
      tx.insert(inboxItems)
        .values(row)
        .onConflictDoUpdate({ target: inboxItems.id, set: row })
        .run();
      return [];
    }
    case "automation.saved": {
      const row = automationToRow(e.payload.automation);
      tx.insert(automations)
        .values(row)
        .onConflictDoUpdate({ target: automations.id, set: row })
        .run();
      return [];
    }
    case "automation.deleted":
      tx.delete(automations).where(eq(automations.id, e.payload.automationId)).run();
      return [];
    case "automation_run.updated": {
      const row = runToRow(e.payload.run);
      tx.insert(automationRuns)
        .values(row)
        .onConflictDoUpdate({ target: automationRuns.id, set: row })
        .run();
      return [];
    }
    case "artifact.created":
      tx.insert(artifacts).values(e.payload.artifact).onConflictDoNothing().run();
      return [];
    case "app_test.run": {
      const { run } = e.payload;
      const row = {
        id: run.id,
        sessionId: run.sessionId,
        projectId: run.projectId,
        state: run.state,
        run,
        startedAt: run.startedAt,
        endedAt: run.endedAt ?? null,
      };
      tx.insert(appTestRuns)
        .values(row)
        .onConflictDoUpdate({ target: appTestRuns.id, set: row })
        .run();
      return [];
    }
    case "session.setup":
    case "checkpoint.created":
    case "message.queued":
    case "message.dequeued":
    case "message.edited":
      applyWorkbenchProjection(tx, e);
      return [];
    case "notice.created":
    case "notice.delivered":
    case "notice.returned":
    case "conflict.created":
    case "send_once.sent":
    case "project_group.created":
    case "project_group.updated":
    case "project_group.deleted":
    case "project_group.memory_entry_changed":
    case "project_group.memory_entry_deleted":
      applyOrchestrationProjection(tx, e);
      return [];
    case "github.synced":
    case "issue.opened":
    case "issue.labeled":
    case "issue.updated":
    case "issue.commented":
    case "pr.opened":
    case "pr.updated":
    case "pr.review_requested":
    case "pr.checks_passed":
    case "pr.checks_failed":
    case "pr.merged":
    case "pr.closed":
    case "review.submitted":
      applyGithubProjection(tx, e);
      return [];
    case "merge_fix.updated":
      // No table: the latest merge_fix.updated event per PR is its projection, read back from
      // the log (MergeFixService), so replaying the log needs nothing here either.
      return [];
    case "tech_debt.imported":
    case "tech_debt.finding_updated":
      applyTechDebtProjection(tx, e);
      return [];
    case "local.change.saved":
    case "local.comment.added":
    case "local.checks.finished":
      applyLocalWorkProjection(tx, e);
      return [];
    case "factory.loop.updated":
    case "factory.item.updated":
    case "factory.digest.created":
    case "factory.lesson.updated":
    case "factory.request.recorded":
    case "factory.repository.updated":
    case "factory.path_claim.updated":
      applyFactoryProjection(tx, e);
      return [];
    case "tutorial.updated":
      applyTutorialProjection(tx, e);
      return [];
    case "runner.registered":
    case "runner.deleted":
    case "runner.connected":
    case "runner.disconnected":
    case "runner.draining":
      applyRunnerProjection(tx, e);
      return [];
    case "goal.set":
    case "goal.verified":
    case "goal.completed":
    case "goal.budget_spent":
    case "goal.failed":
      // Audit only (#85): the goal itself rides on the session row via `session.updated`.
      return [];
    case "project.folder_deleted":
    // Audit only (#182): the project row is archived by the `project.archived` beside it.
    case "remote_agent.action":
      // Audit only (#176): who acted is in the event; the inbox item records it too.
      return [];
    case "settings.updated":
    case "automation.updated":
    case "pty.exited":
    // A background command's end (§7.1): the service acts on the stored event; nothing projects.
    case "background.completed":
    // A note from a runner (#638): the notes service turns it into a notice and a wake.
    case "session.note":
      return [];
    default: {
      const mutations = reduceAgentEvent(new DbProjectionReader(tx), e.sessionId, e.payload, e.ts);
      applyMutations(tx, mutations, { index: e.payload.type !== "item.delta" });
      if (
        e.payload.type === "turn.completed" ||
        e.payload.type === "turn.failed" ||
        e.payload.type === "turn.interrupted"
      ) {
        indexUnfinishedItems(tx, e.sessionId, e.payload.turnId);
      }
      if (e.payload.type === "turn.started") {
        const { threadId, turnId } = e.payload;
        applyTurnLedger(tx, { sessionId: e.sessionId, threadId, turnId, ts: e.ts });
      }
      if (
        e.payload.type === "turn.completed" ||
        e.payload.type === "turn.failed" ||
        e.payload.type === "turn.interrupted"
      ) {
        const { threadId, turnId } = e.payload;
        applyEstimatedUsage(tx, { sessionId: e.sessionId, threadId, turnId, ts: e.ts });
      }
      if (e.payload.type === "usage.updated") {
        const { threadId, turnId, usage } = e.payload;
        applyUsageReport(tx, { sessionId: e.sessionId, threadId, turnId, usage, ts: e.ts });
      }
      return derivedEvents(mutations);
    }
  }
}
