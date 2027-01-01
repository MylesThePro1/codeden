import type { Item, Usage } from "@codeden/contracts";
import { and, asc, eq, gt, isNull, or } from "drizzle-orm";
import { retryOnDatabaseBusy } from "../../db/busy";
import type { Db } from "../../db/client";
import { items, turns } from "../../db/schema";
import { usageLedger } from "../../db/schema-usage";
import { ITEMS_SCAN_CHUNK, yieldToEventLoop } from "../maintenance/cooperative";
import { estimateTokens, itemText } from "./estimate";
import { attribution, ledgerTokens, reportedCost } from "./ledger";

const ADDITIVE = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cacheWriteTokens",
  "reasoningTokens",
  "costUsd",
] as const;

/**
 * Providers whose turn usage was stored as running totals before the ledger existed (the
 * Claude query total and the Codex thread total). Codex also counted cached input inside
 * `inputTokens` then.
 */
const RUNNING_TOTALS: Record<string, { cachedInInput: boolean }> = {
  claude: { cachedInInput: false },
  codex: { cachedInInput: true },
};

/**
 * Turn usage from two consecutive stored running totals. A total smaller than the previous one
 * in any field means the provider process restarted, so the report is the turn's own. Pure.
 */
export function deltaFromTotals(current: Usage, previous: Usage | undefined): Usage {
  if (!previous) return current;
  const reset = ADDITIVE.some((f) => (current[f] ?? 0) < (previous[f] ?? 0));
  if (reset) return current;
  const out: Usage = { ...current };
  for (const f of ADDITIVE) {
    if (current[f] === undefined) continue;
    const diff = (current[f] ?? 0) - (previous[f] ?? 0);
    out[f] = f === "costUsd" ? Math.round(diff * 1e9) / 1e9 : Math.round(diff);
  }
  return out;
}

function hasTokens(u: Usage | null): u is Usage {
  return Boolean(u && ADDITIVE.some((f) => u[f] !== undefined));
}

/**
 * One-time backfill (§12.6): every past turn without a ledger row gets one. Turns that reported
 * usage get its token counts; turns whose provider reports none (Capy, Freebuff, freecode,
 * DeepAI) get an empty row, so they still count as turns and sessions in reports and on the
 * Usage page. Turns written since get their row from the projection, so this is a no-op after
 * the first start. Returns the number of rows added.
 */
export function backfillUsageLedger(db: Db): number {
  const rows = db
    .select({ turn: turns })
    .from(turns)
    .leftJoin(
      usageLedger,
      and(eq(usageLedger.sessionId, turns.sessionId), eq(usageLedger.turnId, turns.id)),
    )
    .where(isNull(usageLedger.turnId))
    .orderBy(asc(turns.sessionId), asc(turns.startedAt))
    .all();
  if (rows.length === 0) return 0;
  // The count lives inside the transaction so a contention retry cannot double it.
  return retryOnDatabaseBusy(() =>
    db.transaction((tx) => {
      let added = 0;
      let previous: { sessionId: string; usage: Usage } | undefined;
      for (const { turn } of rows) {
        const who = attribution(tx, turn.sessionId, turn.id);
        if (!who) continue;
        const reported = hasTokens(turn.usage) ? turn.usage : null;
        if (!reported) {
          tx.insert(usageLedger)
            .values({
              sessionId: turn.sessionId,
              turnId: turn.id,
              threadId: turn.threadId,
              ...who,
              reportedCostUsd: null,
              uncosted: null,
              ts: turn.startedAt,
              updatedAt: turn.completedAt ?? turn.startedAt,
            })
            .onConflictDoNothing()
            .run();
          added++;
          continue;
        }
        const mode = RUNNING_TOTALS[who.provider];
        let usage = reported;
        if (mode) {
          const prev = previous?.sessionId === turn.sessionId ? previous.usage : undefined;
          usage = deltaFromTotals(reported, prev);
          previous = { sessionId: turn.sessionId, usage: reported };
          if (mode.cachedInInput && usage.inputTokens !== undefined) {
            usage = {
              ...usage,
              inputTokens: Math.max(
                0,
                usage.inputTokens - (usage.cachedInputTokens ?? 0) - (usage.cacheWriteTokens ?? 0),
              ),
            };
          }
        }
        tx.insert(usageLedger)
          .values({
            sessionId: turn.sessionId,
            turnId: turn.id,
            threadId: turn.threadId,
            ...who,
            ...ledgerTokens(usage),
            reportedCostUsd: reportedCost(usage),
            uncosted: usage.uncosted?.length ? usage.uncosted : null,
            ts: turn.startedAt,
            updatedAt: turn.completedAt ?? turn.startedAt,
          })
          .onConflictDoNothing()
          .run();
        added++;
      }
      return added;
    }),
  );
}

/**
 * One-time backfill of estimated tokens: ledger turns that reported no token usage or cost
 * get a tokenizer-style estimate from their transcript (prompt, context resent, output and
 * tool results), flagged as estimated. Returns the number of turns updated.
 */
export function backfillEstimatedTokens(db: Db): number {
  const candidates = db
    .select({
      sessionId: usageLedger.sessionId,
      turnId: usageLedger.turnId,
      updatedAt: usageLedger.updatedAt,
    })
    .from(usageLedger)
    .where(
      and(
        eq(usageLedger.inputTokens, 0),
        eq(usageLedger.outputTokens, 0),
        eq(usageLedger.cacheReadTokens, 0),
        eq(usageLedger.cacheWriteTokens, 0),
        isNull(usageLedger.reportedCostUsd),
        eq(usageLedger.tokensEstimated, false),
      ),
    )
    .all();
  if (candidates.length === 0) return 0;
  const bySession = new Map<string, Map<string, string>>();
  for (const c of candidates) {
    const turnsOfSession = bySession.get(c.sessionId) ?? new Map<string, string>();
    turnsOfSession.set(c.turnId, c.updatedAt);
    bySession.set(c.sessionId, turnsOfSession);
  }
  return retryOnDatabaseBusy(() =>
    db.transaction((tx) => {
      let updated = 0;
      for (const [sessionId, targets] of bySession) {
        const rows = tx
          .select({
            turnId: turns.id,
            threadId: turns.threadId,
            startedAt: turns.startedAt,
            completedAt: turns.completedAt,
            data: items.data,
          })
          .from(turns)
          .leftJoin(items, and(eq(items.sessionId, turns.sessionId), eq(items.turnId, turns.id)))
          .where(eq(turns.sessionId, sessionId))
          .orderBy(asc(turns.startedAt), asc(items.position), asc(items.id))
          .all();
        const contextByThread = new Map<string, number>();
        let current:
          | {
              turnId: string;
              threadId: string;
              completed: boolean;
              context: number;
              output: number;
              reasoning: number;
            }
          | undefined;
        const finish = () => {
          if (!current) return;
          const { turnId, threadId, completed, context, output, reasoning } = current;
          const before = contextByThread.get(threadId) ?? 0;
          contextByThread.set(threadId, before + context);
          const updatedAt = targets.get(turnId);
          if (updatedAt === undefined) return;
          targets.delete(turnId);
          // A finished turn with no text is marked done too, or every start reloads its session.
          const empty = output === 0 && context === 0;
          if (empty && !completed) return;
          tx.update(usageLedger)
            .set({
              inputTokens: before + context,
              outputTokens: output,
              reasoningTokens: reasoning,
              tokensEstimated: true,
              reportedCostUsd: null,
              uncosted: null,
              updatedAt,
            })
            .where(and(eq(usageLedger.sessionId, sessionId), eq(usageLedger.turnId, turnId)))
            .run();
          if (!empty) updated++;
        };
        for (const row of rows) {
          if (current?.turnId !== row.turnId) {
            finish();
            current = {
              turnId: row.turnId,
              threadId: row.threadId,
              completed: row.completedAt !== null,
              context: 0,
              output: 0,
              reasoning: 0,
            };
          }
          if (!row.data) continue;
          const text = itemText(row.data as Item);
          current.context += estimateTokens(text.context);
          current.output += estimateTokens(text.output);
          current.reasoning += estimateTokens(text.reasoning);
        }
        finish();
        // Ledger rows whose turn is gone can never be estimated.
        const found = new Set(rows.map((r) => r.turnId));
        for (const [turnId, updatedAt] of targets) {
          if (found.has(turnId)) continue;
          tx.update(usageLedger)
            .set({ tokensEstimated: true, updatedAt })
            .where(and(eq(usageLedger.sessionId, sessionId), eq(usageLedger.turnId, turnId)))
            .run();
        }
      }
      return updated;
    }),
  );
}

export interface EstimatedTokensOptions {
  /** Checked between chunks; lets a closing server stop early. */
  stopped?: () => boolean;
  /** Yields between chunks (tests may shorten it); the event loop by default. */
  yield?: () => Promise<void>;
}

/**
 * The one-time estimate of `backfillEstimatedTokens` in bounded chunks: a huge turn's items are
 * read in keyset pages and the event loop is yielded between them, so startup and live requests
 * are not held behind the scan (#640). Safe to stop partway: rows not yet updated stay
 * candidates for the next start.
 */
export async function backfillEstimatedTokensCooperatively(
  db: Db,
  opts: EstimatedTokensOptions = {},
): Promise<number> {
  const shouldStop = opts.stopped ?? (() => false);
  const give = opts.yield ?? yieldToEventLoop;
  const candidates = db
    .select({
      sessionId: usageLedger.sessionId,
      turnId: usageLedger.turnId,
      updatedAt: usageLedger.updatedAt,
    })
    .from(usageLedger)
    .where(
      and(
        eq(usageLedger.inputTokens, 0),
        eq(usageLedger.outputTokens, 0),
        eq(usageLedger.cacheReadTokens, 0),
        eq(usageLedger.cacheWriteTokens, 0),
        isNull(usageLedger.reportedCostUsd),
        eq(usageLedger.tokensEstimated, false),
      ),
    )
    .all();
  if (candidates.length === 0) return 0;
  const bySession = new Map<string, Map<string, string>>();
  for (const c of candidates) {
    const turnsOfSession = bySession.get(c.sessionId) ?? new Map<string, string>();
    turnsOfSession.set(c.turnId, c.updatedAt);
    bySession.set(c.sessionId, turnsOfSession);
  }
  let updated = 0;
  for (const [sessionId, targets] of bySession) {
    if (shouldStop()) return updated;
    const sessionTurns = db
      .select({
        id: turns.id,
        threadId: turns.threadId,
        startedAt: turns.startedAt,
        completedAt: turns.completedAt,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.startedAt), asc(turns.id))
      .all();
    const found = new Set(sessionTurns.map((t) => t.id));
    const contextByThread = new Map<string, number>();
    for (const turn of sessionTurns) {
      if (shouldStop()) return updated;
      let context = 0;
      let output = 0;
      let reasoning = 0;
      let after: { position: number; id: string } | undefined;
      for (;;) {
        if (shouldStop()) return updated;
        const older = after
          ? or(
              gt(items.position, after.position),
              and(eq(items.position, after.position), gt(items.id, after.id)),
            )
          : undefined;
        const batch = db
          .select({ id: items.id, position: items.position, data: items.data })
          .from(items)
          .where(and(eq(items.sessionId, sessionId), eq(items.turnId, turn.id), older))
          .orderBy(asc(items.position), asc(items.id))
          .limit(ITEMS_SCAN_CHUNK)
          .all();
        for (const row of batch) {
          if (!row.data) continue;
          const text = itemText(row.data as Item);
          context += estimateTokens(text.context);
          output += estimateTokens(text.output);
          reasoning += estimateTokens(text.reasoning);
        }
        if (batch.length < ITEMS_SCAN_CHUNK) break;
        const last = batch[batch.length - 1];
        if (!last) break;
        after = { position: last.position, id: last.id };
        await give();
      }
      const before = contextByThread.get(turn.threadId) ?? 0;
      contextByThread.set(turn.threadId, before + context);
      const updatedAt = targets.get(turn.id);
      if (updatedAt !== undefined) {
        targets.delete(turn.id);
        const empty = output === 0 && context === 0;
        if (!empty || turn.completedAt !== null) {
          if (!empty) updated++;
          retryOnDatabaseBusy(() =>
            db
              .update(usageLedger)
              .set({
                inputTokens: before + context,
                outputTokens: output,
                reasoningTokens: reasoning,
                tokensEstimated: true,
                reportedCostUsd: null,
                uncosted: null,
                updatedAt,
              })
              .where(
                and(
                  eq(usageLedger.sessionId, sessionId),
                  eq(usageLedger.turnId, turn.id),
                  eq(usageLedger.tokensEstimated, false),
                  eq(usageLedger.inputTokens, 0),
                  eq(usageLedger.outputTokens, 0),
                  eq(usageLedger.cacheReadTokens, 0),
                  eq(usageLedger.cacheWriteTokens, 0),
                  isNull(usageLedger.reportedCostUsd),
                ),
              )
              .run(),
          );
        }
      }
      await give();
    }
    if (shouldStop()) return updated;
    // Ledger rows whose turn is gone can never be estimated.
    for (const [turnId, updatedAt] of targets) {
      if (found.has(turnId)) continue;
      retryOnDatabaseBusy(() =>
        db
          .update(usageLedger)
          .set({ tokensEstimated: true, updatedAt })
          .where(and(eq(usageLedger.sessionId, sessionId), eq(usageLedger.turnId, turnId)))
          .run(),
      );
    }
    await give();
  }
  return updated;
}
