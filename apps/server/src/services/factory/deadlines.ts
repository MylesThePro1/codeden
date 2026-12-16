import {
  dueState,
  type FactoryDueRequest,
  type FactoryItem,
  isFactoryDoneStage,
  type Project,
} from "@codeden/contracts";
import { badRequest, notFound } from "../errors";
import { type FactoryContext, raiseInbox } from "./context";

/**
 * Due dates (#31): the owner sets or clears an item's `dueAt`, and while the factory is moving
 * the tick raises one inbox notice per item and due date as the date comes within 24 hours
 * (`DUE_SOON_MS` in the contracts, the same window `queueOrder` in `policy.ts` ranks by). The
 * item's `nudges.due_warning` records the due date it warned for, so the notice is raised once
 * per due date — crossing into overdue updates that same notice's title instead of raising a
 * second one. Clearing the date, or the item finishing, resolves it; a paused or stopped factory
 * raises nothing new (the tick only calls `warnDueSoon` while work is moving).
 */

/** Nudge an item carries while its due warning stands: the due date it warned for. */
export const DUE_WARNING = "due_warning";

/** The inbox item warning about one item's due date. */
export const dueInboxId = (itemId: string) => `inbox:factory-due:${itemId}`;

/** Whether the item's stage is finished, so it needs no due warning any more. */
function finished(item: FactoryItem): boolean {
  return isFactoryDoneStage(item.stage);
}

/** The warning's title and body at `now`: "Due soon: …", or "Overdue: …" once past the date. */
function warningText(item: FactoryItem, now: Date): { title: string; body: string } {
  const due = new Date(item.dueAt as string).toLocaleString([], {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const overdue = dueState(item.dueAt, now) === "overdue";
  return {
    title: `${overdue ? "Overdue" : "Due soon"}: ${item.title}`,
    body: [
      overdue
        ? `"${item.title}" was due ${due} and hasn't finished yet.`
        : `"${item.title}" is due ${due}.`,
      "It moves up its queue tier ahead of later-dated and undated work. Clearing its due date, or finishing it, clears this notice.",
    ].join("\n"),
  };
}

/** Resolve the item's open due warning, if it has one. */
function closeWarning(ctx: FactoryContext, itemId: string, note: string): void {
  const open = ctx.inbox.find(dueInboxId(itemId));
  if (open?.status === "open") ctx.inbox.close(open, "resolved", { note });
}

/**
 * The owner sets or clears an item's due date (#31). Clearing it (or moving it) resolves the
 * warning for the old date at once; the tick raises one for the new date when it comes due soon.
 */
export function setDue(
  ctx: FactoryContext,
  projectId: string,
  itemId: string,
  req: FactoryDueRequest,
): FactoryItem {
  const item = ctx.store.item(itemId);
  if (!item || item.projectId !== projectId) {
    throw notFound(`No factory item ${itemId}`, "item_not_found");
  }
  // The HTTP boundary validates this with `Timestamp`, but a direct caller must not store a
  // date that parses to Invalid Date, which would poison queue ranks and warning reads with NaN.
  if (req.dueAt !== null && Number.isNaN(Date.parse(req.dueAt))) {
    throw badRequest("That due date doesn't parse", "invalid_due_at");
  }
  const cleared = req.dueAt !== item.dueAt;
  const updated = ctx.store.updateItem(item.id, (i) => ({
    ...i,
    dueAt: req.dueAt,
    // A changed date earns its own warning; the old warning's marker no longer matches it.
    nudges:
      cleared && i.nudges[DUE_WARNING] !== undefined
        ? Object.fromEntries(Object.entries(i.nudges).filter(([k]) => k !== DUE_WARNING))
        : i.nudges,
  }));
  if (cleared) {
    closeWarning(
      ctx,
      item.id,
      req.dueAt === null ? "The due date was cleared" : "The due date changed",
    );
  }
  return updated;
}

/**
 * Resolve due warnings that no longer apply: the item finished (merged, reverted, rejected,
 * failed or escalated) or its due date was cleared. Runs every tick (also while paused, so
 * finishing work clears its warning there too) and never raises one.
 */
export function settleDueWarnings(ctx: FactoryContext, projectId: string): void {
  for (const item of ctx.store.items(projectId)) {
    if (!finished(item) && item.dueAt) continue;
    closeWarning(ctx, item.id, finished(item) ? "The work finished" : "The due date was cleared");
    if (item.nudges[DUE_WARNING] !== undefined) {
      ctx.store.updateItem(
        item.id,
        (i) => ({
          ...i,
          nudges: Object.fromEntries(Object.entries(i.nudges).filter(([k]) => k !== DUE_WARNING)),
        }),
        { touch: false },
      );
    }
  }
}

/**
 * Raise (or refresh) the one due warning of each unfinished item now within 24 hours of its due
 * date, or past it. Only called from the tick while the factory is moving (not paused or stopped;
 * draining counts), so a paused factory never warns as if its work were moving. An item already
 * warned for this due date gets no second notice: crossing the date only retitles the open one
 * to "Overdue: …". Ignored work (an untrusted author's issue the factory never took on) never
 * warns; letting it in warns from then on, like any other unfinished item.
 */
export function warnDueSoon(ctx: FactoryContext, project: Project): void {
  const now = ctx.now();
  for (const item of ctx.store.items(project.id)) {
    if (finished(item) || item.stage === "ignored") continue;
    const dueAt = item.dueAt;
    if (!dueAt) continue;
    const state = dueState(dueAt, now);
    if (state === null || state === "scheduled") continue;
    const { title, body } = warningText(item, now);
    const already = item.nudges[DUE_WARNING] === dueAt;
    const existing = ctx.inbox.find(dueInboxId(item.id));
    if (already) {
      // Warned for this date already: only the move from due soon to overdue updates the notice
      // (and a notice the owner dismissed stays dismissed).
      if (existing?.status === "open" && existing.title !== title) {
        raiseInbox(ctx, {
          id: dueInboxId(item.id),
          kind: "due_warning",
          notify: "needs_you",
          priority: state === "overdue" ? "high" : "normal",
          projectId: project.id,
          sessionId: item.builderSessionId,
          issue: item.issue,
          pr: item.pr,
          title,
          body,
        });
      }
      continue;
    }
    raiseInbox(ctx, {
      id: dueInboxId(item.id),
      kind: "due_warning",
      notify: "needs_you",
      priority: state === "overdue" ? "high" : "normal",
      projectId: project.id,
      sessionId: item.builderSessionId,
      issue: item.issue,
      pr: item.pr,
      title,
      body,
    });
    ctx.store.updateItem(
      item.id,
      (i) => ({ ...i, nudges: { ...i.nudges, [DUE_WARNING]: dueAt } }),
      {
        touch: false,
      },
    );
  }
}
