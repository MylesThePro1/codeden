import {
  AlreadyDoneEvidence,
  type FactoryItem,
  type Investigation,
  type Project,
} from "@codeden/contracts";
import { errorMessage } from "../errors";
import type { FactoryContext } from "./context";
import { closeInboxFor } from "./merge";

/**
 * Analysis or reproduction found the work already on the base branch (#635). With verified
 * evidence (a commit and a passing test) the item settles, the issue is commented on and closed
 * as completed, the inbox item is cleared and dependents unblock. A failed comment or close is
 * retried by the loop on later ticks without repeating the comment. Without that evidence the
 * item still stops and asks a person, as uncertain cases do.
 */

/** The evidence for "already done", when both parts are present and well formed. */
export function verifiedEvidence(
  commit: string | undefined,
  testPath: string | undefined,
): AlreadyDoneEvidence | null {
  const parsed = AlreadyDoneEvidence.safeParse({ commit: commit ?? "", testPath: testPath ?? "" });
  return parsed.success ? parsed.data : null;
}

function commentBody(done: NonNullable<FactoryItem["alreadyDone"]>): string {
  return [
    "**CodeDen software factory**: this is already done on the base branch.",
    "",
    done.summary,
    "",
    `Fixed by commit \`${done.commit}\`; covered by \`${done.testPath}\`. Closing this issue.`,
  ].join("\n");
}

/** Comment on and close the issue once; retry-safe. */
export async function closeAlreadyDone(
  ctx: FactoryContext,
  projectId: string,
  item: FactoryItem,
): Promise<FactoryItem> {
  const done = item.alreadyDone;
  const issue = item.issue;
  if (!done || done.closedAt || !issue) return item;
  let current = item;
  if (!done.commentedAt) {
    try {
      await ctx.github.comment(projectId, issue.number, commentBody(done));
    } catch (error) {
      ctx.log?.(`factory: commenting on #${issue.number} already done: ${errorMessage(error)}`);
      return current;
    }
    const at = ctx.now().toISOString();
    current = ctx.store.updateItem(item.id, (i) =>
      i.alreadyDone && !i.alreadyDone.commentedAt
        ? { ...i, alreadyDone: { ...i.alreadyDone, commentedAt: at } }
        : i,
    );
  }
  try {
    await ctx.github.closeIssue(projectId, issue.number);
  } catch (error) {
    ctx.log?.(`factory: closing #${issue.number} already done: ${errorMessage(error)}`);
    return current;
  }
  const at = ctx.now().toISOString();
  return ctx.store.updateItem(item.id, (i) => {
    if (!i.alreadyDone || i.alreadyDone.closedAt) return i;
    return {
      ...i,
      alreadyDone: { ...i.alreadyDone, closedAt: at },
      note: `Already done on the base branch; closed #${issue.number} with a comment`,
    };
  });
}

/** Retry closing the issues found already done, whatever their item's stage by now. */
export async function closeAlreadyDoneIssues(ctx: FactoryContext, project: Project): Promise<void> {
  for (const item of ctx.store.items(project.id)) {
    if (item.alreadyDone && !item.alreadyDone.closedAt) {
      await closeAlreadyDone(ctx, project.id, item);
    }
  }
}

/** Settle an item whose work is already on the base branch and comment on and close its issue. */
export async function settleAlreadyDone(
  ctx: FactoryContext,
  item: FactoryItem,
  investigation: Investigation,
  summary: string,
  evidence: AlreadyDoneEvidence,
  reason: string,
): Promise<void> {
  const at = ctx.now().toISOString();
  const settled = ctx.store.updateItem(item.id, (i) => ({
    ...i,
    stage: "rejected",
    investigation,
    alreadyDone: {
      summary,
      commit: evidence.commit,
      testPath: evidence.testPath,
      reportedAt: at,
      commentedAt: null,
      closedAt: null,
    },
    reason,
    failureKind: null,
    note: i.issue
      ? `Already done on the base branch; closing #${i.issue.number}`
      : "Already done on the base branch",
    finishedAt: i.finishedAt ?? at,
  }));
  closeInboxFor(ctx, item.id, "already done on the base branch");
  const stopped = ctx.inbox.find(`inbox:factory-stopped:${item.id}`);
  if (stopped?.status === "open") {
    ctx.inbox.close(stopped, "resolved", { note: "already done on the base branch" });
  }
  await closeAlreadyDone(ctx, item.projectId, settled);
}
