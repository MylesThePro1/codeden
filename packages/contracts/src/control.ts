import { z } from "zod";
import { GitHubIssueRef, GitHubPrRef, Id, Timestamp } from "./common";
import { InboxItemKind } from "./entities/inbox";

/**
 * The Control page's daily summary (#33): one plain-words view across every project of what
 * went live today, what is stuck and why, and what needs an answer from the owner. Aggregated
 * on the server from the per-project factory digests, factory/session state and the inbox; it
 * replaces none of them. `went live` means merged to the default branch today: merged and
 * reverted merges stay marked apart, as do factory and session work.
 */

/** One thing that went live today (merged), from the factory or from a session of its own. */
export const DailyControlWentLive = z.object({
  /** Factory work (a digest `shipped` record) or a session's own completed work. */
  source: z.enum(["factory", "session"]),
  title: z.string(),
  issue: GitHubIssueRef.nullable(),
  pr: GitHubPrRef.nullable(),
  /** The session that did it, on session entries; null on factory entries (the digest records the item, not its builder). */
  sessionId: Id.nullable(),
  /** The factory work item, on factory entries. */
  factoryItemId: Id.nullable(),
  /** Its merge was reverted afterwards, so it is not live any more: kept apart, not dropped. */
  reverted: z.boolean(),
});
export type DailyControlWentLive = z.infer<typeof DailyControlWentLive>;

/** One thing blocked from progress, with the reason in plain words. */
export const DailyControlStuck = z.object({
  /** A factory work item, a session of its own, or the project's paused factory loop. */
  source: z.enum(["factory", "session", "loop"]),
  title: z.string(),
  /** Why it is stuck, in plain words (what a person has to do, or what went wrong). */
  reason: z.string().min(1),
  sessionId: Id.nullable(),
  factoryItemId: Id.nullable(),
  /** The inbox item about it, when one waits; null when it is only stuck here. */
  inboxItemId: Id.nullable(),
  issue: GitHubIssueRef.nullable(),
  pr: GitHubPrRef.nullable(),
});
export type DailyControlStuck = z.infer<typeof DailyControlStuck>;

/**
 * One thing waiting on the owner: exactly the open inbox items the inbox itself treats as
 * waiting on you (`inboxWaitsOnYou`), plus open start conflicts. Nothing invented.
 */
export const DailyControlNeedsAnswer = z.object({
  /** The inbox item id (a conflict's record id is its inbox item id). */
  inboxItemId: Id,
  kind: InboxItemKind,
  title: z.string(),
  sessionId: Id.nullable(),
  issue: GitHubIssueRef.nullable(),
  pr: GitHubPrRef.nullable(),
});
export type DailyControlNeedsAnswer = z.infer<typeof DailyControlNeedsAnswer>;

/** One project's slice of the day. A section with nothing in it is an empty list, said so in the UI. */
export const DailyControlProject = z.object({
  projectId: Id,
  projectName: z.string(),
  wentLive: z.array(DailyControlWentLive),
  stuck: z.array(DailyControlStuck),
  needsAnswer: z.array(DailyControlNeedsAnswer),
  /** The section sizes, so the page can say "nothing stuck" without counting lines itself. */
  counts: z.object({
    wentLive: z.int().nonnegative(),
    stuck: z.int().nonnegative(),
    needsAnswer: z.int().nonnegative(),
  }),
});
export type DailyControlProject = z.infer<typeof DailyControlProject>;

/**
 * `GET /api/control/daily-summary`: today's summary across all projects. `projects` holds only
 * projects with something to say (a project with no merges, nothing stuck and nothing waiting
 * is left out), in the canonical project order.
 */
export const DailyControlSummary = z.object({
  /** Local day, `YYYY-MM-DD`, the day the factory digests use. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  generatedAt: Timestamp,
  projects: z.array(DailyControlProject),
});
export type DailyControlSummary = z.infer<typeof DailyControlSummary>;
