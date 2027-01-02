import type { GithubIssue, GithubPr, Session, TechDebtSignals } from "@codeden/contracts";
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  or,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { retryOnDatabaseBusy } from "../../db/busy";
import type { Db } from "../../db/client";
import { rowToSession } from "../../db/rows";
import {
  githubIssues,
  githubPrs,
  githubSyncState,
  items,
  queuedMessages,
  sessions,
  turns,
} from "../../db/schema";
import type { RanCommand } from "./pr-origin";
import { rowToIssue, rowToPr } from "./rows";

export type IssueStateFilter = "open" | "closed" | "all";

/** Sync cursors and ETags of one project (`github_sync_state`). */
export interface SyncState {
  etags: Record<string, string>;
  since: string | null;
  baselineAt: string | null;
  /** Last successful poll (a failed attempt does not move it). */
  lastSyncAt: string | null;
  lastError: string | null;
  /** Rate-limit reset while paused (ISO), or null when sync is not paused for a limit. */
  rateLimitedUntil: string | null;
}

/** Reads of the GitHub projections and the operational sync state. */
export class GithubStore {
  constructor(private readonly db: Db) {}

  issues(projectId: string, state: IssueStateFilter = "open", limit = 500): GithubIssue[] {
    const rows = this.db
      .select()
      .from(githubIssues)
      .where(
        and(
          eq(githubIssues.projectId, projectId),
          state === "all" ? undefined : eq(githubIssues.state, state),
        ),
      )
      .orderBy(desc(githubIssues.updatedAt))
      .limit(limit)
      .all();
    const bySession = this.sessionsByIssue(projectId);
    return rows.map((r) => rowToIssue(r, bySession.get(r.number) ?? []));
  }

  issue(projectId: string, number: number): GithubIssue | undefined {
    const row = this.db
      .select()
      .from(githubIssues)
      .where(and(eq(githubIssues.projectId, projectId), eq(githubIssues.number, number)))
      .get();
    return row
      ? rowToIssue(row, this.sessionsByIssue(projectId, number).get(number) ?? [])
      : undefined;
  }

  /** Numbers of the project's issues closed as completed. */
  completedIssues(projectId: string): Set<number> {
    const rows = this.db
      .select({ number: githubIssues.number })
      .from(githubIssues)
      .where(
        and(
          eq(githubIssues.projectId, projectId),
          eq(githubIssues.state, "closed"),
          eq(githubIssues.stateReason, "completed"),
        ),
      )
      .all();
    return new Set(rows.map((r) => r.number));
  }

  /** `open` includes drafts; `closed` includes merged PRs. */
  prs(projectId: string, state: IssueStateFilter = "open", limit = 500): GithubPr[] {
    const states =
      state === "open" ? ["open", "draft"] : state === "closed" ? ["closed", "merged"] : undefined;
    return this.db
      .select()
      .from(githubPrs)
      .where(
        and(
          eq(githubPrs.projectId, projectId),
          states ? inArray(githubPrs.state, states) : undefined,
        ),
      )
      .orderBy(desc(githubPrs.updatedAt))
      .limit(limit)
      .all()
      .map(rowToPr);
  }

  /**
   * One page of the all-projects work queue from `github_issues`: open issues in `projectIds`,
   * most recently updated first, continuing strictly after `after` (the queue cursor's row:
   * `(updatedAt, projectId, number)`, each descending, is unique across both projection tables
   * because a repo's issue and PR numbers share one namespace). The caller asks for `limit + 1`
   * per table and merges the two streams, so a page never reads more than a page per table.
   */
  queueIssues(
    projectIds: string[],
    after: WorkQueueCursor | null,
    limit: number,
    filters: { label?: string; olderThanIso?: string } = {},
  ) {
    if (projectIds.length === 0) return [];
    return this.db
      .select()
      .from(githubIssues)
      .where(
        and(
          inArray(githubIssues.projectId, projectIds),
          eq(githubIssues.state, "open"),
          filters.label ? hasLabel(filters.label) : undefined,
          filters.olderThanIso ? lt(githubIssues.updatedAt, filters.olderThanIso) : undefined,
          after
            ? queueAfter(githubIssues.updatedAt, githubIssues.projectId, githubIssues.number, after)
            : undefined,
        ),
      )
      .orderBy(
        desc(githubIssues.updatedAt),
        desc(githubIssues.projectId),
        desc(githubIssues.number),
      )
      .limit(limit)
      .all();
  }

  /** The work queue's PR page: open and draft PRs in `projectIds`, failing checks only when asked. */
  queuePrs(
    projectIds: string[],
    after: WorkQueueCursor | null,
    limit: number,
    failingOnly: boolean,
    olderThanIso?: string,
  ) {
    if (projectIds.length === 0) return [];
    return this.db
      .select()
      .from(githubPrs)
      .where(
        and(
          inArray(githubPrs.projectId, projectIds),
          inArray(githubPrs.state, ["open", "draft"]),
          failingOnly ? checksFailed() : undefined,
          olderThanIso ? lt(githubPrs.updatedAt, olderThanIso) : undefined,
          after
            ? queueAfter(githubPrs.updatedAt, githubPrs.projectId, githubPrs.number, after)
            : undefined,
        ),
      )
      .orderBy(desc(githubPrs.updatedAt), desc(githubPrs.projectId), desc(githubPrs.number))
      .limit(limit)
      .all();
  }

  /**
   * Open-work counts over the queue's scope: open issues, open PRs, and PRs with failing checks.
   * Three `count()` queries per page (the projections have no (project, state, updated_at)
   * index yet, so these scan — noted as a minor; counts are per-request and cheap at project
   * scale, and folding them into the page query would couple the counts to the page's filters).
   */
  queueCounts(projectIds: string[]): { issues: number; prs: number; failingChecks: number } {
    if (projectIds.length === 0) return { issues: 0, prs: 0, failingChecks: 0 };
    const n = (rows: Array<{ n: number }>) => rows[0]?.n ?? 0;
    const issues = n(
      this.db
        .select({ n: count() })
        .from(githubIssues)
        .where(and(inArray(githubIssues.projectId, projectIds), eq(githubIssues.state, "open")))
        .all(),
    );
    const prScope = and(
      inArray(githubPrs.projectId, projectIds),
      inArray(githubPrs.state, ["open", "draft"]),
    );
    const prs = n(this.db.select({ n: count() }).from(githubPrs).where(prScope).all());
    const failing = n(
      this.db.select({ n: count() }).from(githubPrs).where(and(prScope, checksFailed())).all(),
    );
    return { issues, prs, failingChecks: failing };
  }

  /**
   * Sessions linked to one page of queue entries: only sessions whose issue (or PR) number is
   * on the page, per project — a page never loads every session of every project.
   */
  sessionsForQueue(
    issueKeys: Array<{ projectId: string; number: number }>,
    prKeys: Array<{ projectId: string; number: number }>,
  ) {
    const conditions: Array<ReturnType<typeof and>> = [];
    const byProject = (
      keys: Array<{ projectId: string; number: number }>,
      column: typeof sessions.issue | typeof sessions.pr,
    ) => {
      const numbers = new Map<string, number[]>();
      for (const k of keys)
        numbers.set(k.projectId, [...(numbers.get(k.projectId) ?? []), k.number]);
      for (const [projectId, nums] of numbers) {
        conditions.push(
          and(
            eq(sessions.projectId, projectId),
            inArray(sql<number>`json_extract(${column}, '$.number')`, nums),
          ),
        );
      }
    };
    byProject(issueKeys, sessions.issue);
    byProject(prKeys, sessions.pr);
    if (conditions.length === 0) return [];
    return this.db
      .select({
        id: sessions.id,
        projectId: sessions.projectId,
        issue: sessions.issue,
        pr: sessions.pr,
      })
      .from(sessions)
      .where(or(...conditions))
      .all();
  }

  /**
   * The tech-debt signals (#201) of one project, from the same projections the work queue
   * reads: open issues with their labels and age buckets, and open PRs that are stale or red.
   * `cutoffs` are ISO times computed by the caller, so the clock stays in the service.
   */
  techDebtSignals(
    projectId: string,
    cutoffs: { staleBefore: string; week: string; month: string; quarter: string },
  ): Omit<TechDebtSignals, "staleAfterDays"> {
    const n = (rows: Array<{ n: number }>) => rows[0]?.n ?? 0;
    const openIssue = and(eq(githubIssues.projectId, projectId), eq(githubIssues.state, "open"));
    const issues = n(this.db.select({ n: count() }).from(githubIssues).where(openIssue).all());
    const unlabeled = n(
      this.db
        .select({ n: count() })
        .from(githubIssues)
        .where(and(openIssue, sql`json_array_length(${githubIssues.labels}) = 0`))
        .all(),
    );
    const byLabel = this.db
      .select({ label: sql<string>`je.value`, n: count() })
      .from(githubIssues)
      .innerJoin(sql`json_each(${githubIssues.labels}) AS je`, sql`1`)
      .where(openIssue)
      .groupBy(sql`je.value`)
      .orderBy(sql`COUNT(*) DESC`, sql`je.value`)
      .all()
      .map((r) => ({ label: r.label, count: r.n }));
    const ageOf = sql<string>`CASE
      WHEN COALESCE(${githubIssues.createdAt}, ${githubIssues.updatedAt}) >= ${cutoffs.week} THEN 'week'
      WHEN COALESCE(${githubIssues.createdAt}, ${githubIssues.updatedAt}) >= ${cutoffs.month} THEN 'month'
      WHEN COALESCE(${githubIssues.createdAt}, ${githubIssues.updatedAt}) >= ${cutoffs.quarter} THEN 'quarter'
      ELSE 'older' END`;
    const ageRows = this.db
      .select({ bucket: ageOf, n: count() })
      .from(githubIssues)
      .where(openIssue)
      .groupBy(ageOf)
      .all();
    const aging = (["week", "month", "quarter", "older"] as const).map((bucket) => ({
      bucket,
      count: ageRows.find((r) => r.bucket === bucket)?.n ?? 0,
    }));
    const oldestIssue =
      this.db
        .select({ at: min(githubIssues.updatedAt) })
        .from(githubIssues)
        .where(openIssue)
        .get()?.at ?? null;

    const openPr = and(
      eq(githubPrs.projectId, projectId),
      inArray(githubPrs.state, ["open", "draft"]),
    );
    const prs = n(this.db.select({ n: count() }).from(githubPrs).where(openPr).all());
    const stale = n(
      this.db
        .select({ n: count() })
        .from(githubPrs)
        .where(and(openPr, lt(githubPrs.updatedAt, cutoffs.staleBefore)))
        .all(),
    );
    const failingChecks = n(
      this.db.select({ n: count() }).from(githubPrs).where(and(openPr, checksFailed())).all(),
    );
    const oldestPr =
      this.db
        .select({ at: min(githubPrs.updatedAt) })
        .from(githubPrs)
        .where(openPr)
        .get()?.at ?? null;
    const attention = this.db
      .select({
        number: githubPrs.number,
        title: githubPrs.title,
        url: githubPrs.url,
        updatedAt: githubPrs.updatedAt,
        checks: githubPrs.checks,
      })
      .from(githubPrs)
      .where(and(openPr, or(lt(githubPrs.updatedAt, cutoffs.staleBefore), checksFailed())))
      .orderBy(desc(githubPrs.updatedAt))
      .limit(20)
      .all()
      .map((r) => ({
        number: r.number,
        title: r.title,
        url: r.url,
        updatedAt: r.updatedAt,
        checks: r.checks?.state ?? ("none" as const),
        stale: r.updatedAt < cutoffs.staleBefore,
        failingChecks: r.checks?.state === "failure",
      }));

    return {
      issues: { open: issues, unlabeled, byLabel, aging, oldestUpdatedAt: oldestIssue },
      prs: {
        open: prs,
        stale,
        failingChecks,
        oldestUpdatedAt: oldestPr,
        attention,
      },
    };
  }

  pr(projectId: string, number: number): GithubPr | undefined {
    const row = this.db
      .select()
      .from(githubPrs)
      .where(and(eq(githubPrs.projectId, projectId), eq(githubPrs.number, number)))
      .get();
    return row ? rowToPr(row) : undefined;
  }

  /** Project sessions, for linking PRs to sessions by head branch. */
  projectSessions(projectId: string): Session[] {
    return this.db
      .select()
      .from(sessions)
      .where(eq(sessions.projectId, projectId))
      .all()
      .map(rowToSession);
  }

  /** A session's PRs in the project, in any state, newest first. */
  prsOf(projectId: string, sessionId: string): GithubPr[] {
    return this.db
      .select()
      .from(githubPrs)
      .where(and(eq(githubPrs.sessionId, sessionId), eq(githubPrs.projectId, projectId)))
      .orderBy(desc(githubPrs.number))
      .all()
      .map(rowToPr);
  }

  /** Whether messages wait for the session's turn to end. */
  hasQueuedMessages(sessionId: string): boolean {
    const row = this.db
      .select({ id: queuedMessages.id })
      .from(queuedMessages)
      .where(eq(queuedMessages.sessionId, sessionId))
      .get();
    return row !== undefined;
  }

  /**
   * The shell commands of these sessions (their subagents included) that were running at some
   * point between two instants. One that never ended ran as long as its turn: after a crash the
   * turn is closed, its commands aren't. Only sessions with a turn running then are read, not
   * every item.
   */
  commandsDuring(sessionIds: string[], from: string, to: string): RanCommand[] {
    const active = this.db
      .selectDistinct({ id: turns.sessionId })
      .from(turns)
      .where(
        and(
          inArray(turns.sessionId, sessionIds),
          lte(turns.startedAt, to),
          or(isNull(turns.completedAt), gte(turns.completedAt, from)),
        ),
      )
      .all();
    return this.db
      .select({ sessionId: items.sessionId, item: items.data })
      .from(items)
      .leftJoin(turns, and(eq(turns.sessionId, items.sessionId), eq(turns.id, items.turnId)))
      .where(
        and(
          inArray(
            items.sessionId,
            active.map((s) => s.id),
          ),
          eq(items.kind, "tool_call"),
          lte(items.createdAt, to),
          or(
            gte(items.updatedAt, from),
            and(
              eq(items.status, "in_progress"),
              or(isNull(turns.completedAt), gte(turns.completedAt, from)),
            ),
          ),
        ),
      )
      .all()
      .flatMap(({ sessionId, item }) =>
        item.kind === "tool_call" && item.toolKind === "command" ? [{ sessionId, item }] : [],
      );
  }

  syncState(projectId: string): SyncState {
    const row = this.db
      .select()
      .from(githubSyncState)
      .where(eq(githubSyncState.projectId, projectId))
      .get();
    return {
      etags: row?.etags ?? {},
      since: row?.since ?? null,
      baselineAt: row?.baselineAt ?? null,
      lastSyncAt: row?.lastSyncAt ?? null,
      lastError: row?.lastError ?? null,
      rateLimitedUntil: row?.rateLimitedUntil ?? null,
    };
  }

  saveSyncState(projectId: string, state: SyncState): void {
    const row = { projectId, ...state, updatedAt: new Date().toISOString() };
    retryOnDatabaseBusy(() =>
      this.db
        .insert(githubSyncState)
        .values(row)
        .onConflictDoUpdate({ target: githubSyncState.projectId, set: row })
        .run(),
    );
  }

  /** Session ids by issue. Reads two columns: decoding whole sessions here blocked the server. */
  private sessionsByIssue(projectId: string, number?: number): Map<number, string[]> {
    const map = new Map<number, string[]>();
    const rows = this.db
      .select({ id: sessions.id, issue: sessions.issue })
      .from(sessions)
      .where(
        and(
          eq(sessions.projectId, projectId),
          isNotNull(sessions.issue),
          number === undefined
            ? undefined
            : sql`json_extract(${sessions.issue}, '$.number') = ${number}`,
        ),
      )
      .all();
    for (const s of rows) {
      if (!s.issue) continue;
      map.set(s.issue.number, [...(map.get(s.issue.number) ?? []), s.id]);
    }
    return map;
  }
}

/** The row a work-queue cursor continues after: its place in the descending queue order. */
export interface WorkQueueCursor {
  at: string;
  projectId: string;
  number: number;
}

/**
 * Strictly after `after` in (updatedAt, projectId, number)-descending order. Text compares
 * binary (SQLite's default collation); the service merges with the same code-unit order.
 */
function queueAfter(
  updatedAt: SQLWrapper,
  projectId: SQLWrapper,
  number: SQLWrapper,
  after: WorkQueueCursor,
) {
  return sql<boolean>`(${updatedAt} < ${after.at}
    OR (${updatedAt} = ${after.at} AND ${projectId} < ${after.projectId})
    OR (${updatedAt} = ${after.at} AND ${projectId} = ${after.projectId} AND ${number} < ${after.number}))`;
}

/** PRs whose head-commit checks failed (red CI), read from the checks JSON. */
function checksFailed() {
  return sql<boolean>`json_extract(${githubPrs.checks}, '$.state') = 'failure'`;
}

/** Issues carrying `label` (exact), read from the labels JSON. */
function hasLabel(label: string) {
  return sql<boolean>`EXISTS (SELECT 1 FROM json_each(${githubIssues.labels}) AS je WHERE je.value = ${label})`;
}
