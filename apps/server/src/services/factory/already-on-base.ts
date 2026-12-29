import type {
  FactoryAlreadyOnBaseReport,
  FactoryItem,
  GitHubPrRef,
  Project,
  Session,
} from "@codeden/contracts";
import { badRequest, errorMessage } from "../errors";
import type { FactoryContext } from "./context";
import { closeInboxFor } from "./merge";

/**
 * A rebuild that finds the change already on the default branch reports it instead of opening a
 * replacement PR. The item settles as already done and the PR it was replacing is closed with a
 * comment. The report is idempotent and the close is retried by the loop until GitHub accepts
 * it, so a transient GitHub failure never leaves the old PR open.
 */

function isOpen(state: GitHubPrRef["state"]): boolean {
  return state === "open" || state === "draft";
}

function builderItem(ctx: FactoryContext, session: Session): FactoryItem | undefined {
  if (!session.projectId) return undefined;
  return ctx.store.items(session.projectId).find((i) => i.builderSessionId === session.id);
}

/** Comment on and close the rebuilt item's original PR once; retry-safe. */
export async function closeAlreadyOnBase(
  ctx: FactoryContext,
  project: Project,
  item: FactoryItem,
): Promise<FactoryItem> {
  const report = item.alreadyOnBase;
  const old = item.rebuiltFrom;
  if (!report || report.closedAt || !old) return item;
  const state = ctx.github.prRef(project.id, old.number)?.state ?? old.state;
  const open = isOpen(state);
  if (open) {
    try {
      await ctx.github.closePr(
        project.id,
        old.number,
        `The CodeDen factory is closing this pull request because its work is already on the default branch: ${report.summary}`,
      );
    } catch (error) {
      ctx.log?.(
        `factory: closing #${old.number} already on the default branch: ${errorMessage(error)}`,
      );
      return item;
    }
  }
  const at = ctx.now().toISOString();
  return ctx.store.updateItem(item.id, (i) => {
    if (!i.alreadyOnBase || i.alreadyOnBase.closedAt) return i;
    return {
      ...i,
      rebuiltFrom: i.rebuiltFrom
        ? { ...i.rebuiltFrom, state: open ? "closed" : i.rebuiltFrom.state }
        : null,
      alreadyOnBase: { ...i.alreadyOnBase, closedAt: at },
      note: open
        ? `Already on the default branch; closed #${old.number} with a comment`
        : `Already on the default branch; #${old.number} was already ${state}`,
    };
  });
}

/** `factory_report_already_on_base`: a rebuilding builder reports no replacement PR is needed. */
export async function reportAlreadyOnBase(
  ctx: FactoryContext,
  session: Session,
  report: FactoryAlreadyOnBaseReport,
): Promise<{ recorded: boolean; next: string }> {
  const item = builderItem(ctx, session);
  if (!item) throw badRequest("You are not building a factory work item", "not_a_builder");
  const old = item.rebuiltFrom;
  if (!old) {
    throw badRequest(
      "This item is not rebuilding a pull request; open the pull request as usual",
      "not_a_rebuild",
    );
  }
  if (item.alreadyOnBase) {
    if (!item.alreadyOnBase.closedAt) {
      await closeAlreadyOnBase(ctx, ctx.projects.get(item.projectId), item);
    }
    return {
      recorded: false,
      next: `Already recorded. The factory is closing #${old.number} with a comment and no replacement pull request is needed. Call \`finish\` now.`,
    };
  }
  if (item.stage !== "building" || item.pr) {
    throw badRequest(
      "A rebuild can report already on the default branch only before it opens a replacement pull request",
      "not_rebuilding",
    );
  }
  const at = ctx.now().toISOString();
  const settled = ctx.store.updateItem(item.id, (i) => ({
    ...i,
    stage: "rejected",
    alreadyOnBase: { summary: report.summary, reportedAt: at, closedAt: null },
    reason: `Already on the default branch: ${report.summary}`,
    failureKind: null,
    note: `Already on the default branch; closing #${old.number}`,
    finishedAt: i.finishedAt ?? at,
  }));
  closeInboxFor(ctx, item.id, "already on the default branch");
  await closeAlreadyOnBase(ctx, ctx.projects.get(item.projectId), settled);
  return {
    recorded: true,
    next: `Recorded: the change is already on the default branch, so no replacement pull request is needed. The factory comments on and closes #${old.number}. Call \`finish\` now with outcome \`success\`.`,
  };
}
