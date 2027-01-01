import { performance } from "node:perf_hooks";
import type { StatementSync } from "node:sqlite";
import type { Item } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { retryOnDatabaseBusy } from "../../db/busy";
import type { Db } from "../../db/client";
import { itemSearchBackfill } from "../../db/schema-search";
import type { Tx } from "../../events/projection-db";
import { ITEMS_SCAN_CHUNK, yieldToEventLoop } from "../maintenance/cooperative";
import type { RequestPace } from "../maintenance/request-pace";
import { indexItem } from "./index-writer";
import { indexedText } from "./item-text";

/**
 * Items read per transaction. Each batch holds the event loop (`node:sqlite` is synchronous):
 * at this size about 25 ms, now and then a few hundred when FTS5 merges its segments.
 */
export const BACKFILL_BATCH = 500;
/** How often a running backfill logs its progress. */
const PROGRESS_EVERY_MS = 5_000;
/** A batch slower than this shrinks the next one so requests aren't left waiting (#640). */
const BATCH_BUDGET_MS = 25;
/** The smallest adaptive batch (or the configured size, when that is smaller). */
const MIN_BATCH = 25;
/** The first batch after startup starts small and grows while batches stay fast. */
const INITIAL_BATCH = 125;

export interface SearchBackfillOptions {
  log?: (message: string) => void;
  batchSize?: number;
  /** Clock for the progress log (tests). */
  now?: () => number;
  /** Waits for a quiet gap between batches so HTTP requests are served first (#640). */
  pace?: RequestPace;
}

interface StoredItem {
  rowid: number;
  session_id: string;
  id: string;
  data: string;
}

interface Statements {
  pending: StatementSync;
  read: StatementSync;
  upsert: StatementSync;
  remove: StatementSync;
}

/**
 * Indexes the items transcript search hasn't seen (§6), in the background once the server
 * listens: every item stored before search existed, and items an older build wrote in between.
 * It reads `items` in rowid order, a batch per transaction that also saves where it got to, so
 * an interrupted backfill continues from there. Search returns what is indexed so far.
 */
export class SearchBackfill {
  private stopped = false;
  private running: Promise<void> | undefined;
  private prepared: Statements | undefined;

  constructor(
    private readonly db: Db,
    private readonly opts: SearchBackfillOptions = {},
  ) {}

  /** Start in the background (once). Failures are logged, never thrown. */
  start(): void {
    this.running ??= this.run().catch((error: unknown) => {
      this.opts.log?.(`search: indexing transcripts stopped: ${String(error)}`);
    });
  }

  /** Stop after the current batch; resolves once it has. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.running;
  }

  /** How many stored items the backfill hasn't read yet. */
  pending(): number {
    const row = this.statements().pending.get(resumePoint(this.db)) as { n: number };
    return row.n;
  }

  /** Index the next batch in one transaction. Returns how many items it read; 0 when done. */
  step(limit = this.opts.batchSize ?? BACKFILL_BATCH): number {
    const s = this.statements();
    // The whole batch transaction retries on contention (it is idempotent from the resume point).
    return retryOnDatabaseBusy(() =>
      this.db.transaction((tx) => {
        const batch = s.read.all(resumePoint(tx), limit);
        const last = batch.at(-1) as StoredItem | undefined;
        if (!last) return 0;
        for (const row of batch) this.index(tx, s, row as unknown as StoredItem);
        tx.insert(itemSearchBackfill)
          .values({ id: 1, afterRowid: last.rowid })
          .onConflictDoUpdate({ target: itemSearchBackfill.id, set: { afterRowid: last.rowid } })
          .run();
        return batch.length;
      }),
    );
  }

  /** Read every batch, yielding to the event loop between them, and log the progress. */
  async run(): Promise<void> {
    const log = this.opts.log ?? (() => {});
    const now = this.opts.now ?? Date.now;
    // Let the startup path return before counting and indexing (#640).
    await yieldToEventLoop();
    if (this.stopped) return;
    const total = await this.countPending();
    if (this.stopped || total === 0) return;
    log(`search: indexing ${total} transcript items in the background`);
    const started = now();
    let lastLog = started;
    let read = 0;
    const configured = this.opts.batchSize ?? BACKFILL_BATCH;
    const floor = Math.min(MIN_BATCH, configured);
    let batchSize = Math.min(configured, INITIAL_BATCH);
    while (!this.stopped) {
      // Let an HTTP request in progress finish before taking the event loop for a batch.
      await this.opts.pace?.waitForQuiet();
      if (this.stopped) return;
      const at = performance.now();
      const n = this.step(batchSize);
      const elapsed = performance.now() - at;
      if (n === 0) {
        log(`search: indexed ${read} transcript items in ${seconds(now() - started)}`);
        return;
      }
      read += n;
      // FTS5 merges and huge rows can make a batch much slower than usual: shrink the next one so
      // health checks and other requests don't wait behind it; grow back while batches are quick.
      if (elapsed > BATCH_BUDGET_MS) {
        batchSize = Math.max(
          floor,
          Math.min(batchSize, Math.floor((batchSize * BATCH_BUDGET_MS) / elapsed)),
        );
      } else if (elapsed < BATCH_BUDGET_MS / 3 && batchSize < configured) {
        batchSize = Math.min(configured, Math.ceil(batchSize * 1.5));
      }
      if (now() - lastLog >= PROGRESS_EVERY_MS) {
        lastLog = now();
        log(`search: indexed ${Math.min(read, total)} of ${total} transcript items`);
      }
      await yieldToEventLoop();
    }
  }

  /**
   * `pending()` without holding the event loop: a huge items table is counted in rowid ranges
   * between yields (#640).
   */
  private async countPending(): Promise<number> {
    const c = this.db.$client;
    const maxRow =
      (c.prepare("SELECT max(rowid) AS m FROM items").get() as { m: number | null }).m ?? 0;
    const from = resumePoint(this.db);
    if (maxRow <= from) return 0;
    const count = c.prepare("SELECT count(*) AS n FROM items WHERE rowid > ? AND rowid <= ?");
    let total = 0;
    for (let after = from; after < maxRow; after += ITEMS_SCAN_CHUNK) {
      if (this.stopped) return total;
      const upto = Math.min(after + ITEMS_SCAN_CHUNK, maxRow);
      total += (count.get(after, upto) as { n: number }).n;
      await yieldToEventLoop();
    }
    return total;
  }

  /**
   * One stored item, written straight to `item_search` with its rowid as the row id (as
   * `indexItem` does, with one prepared statement for the whole backfill).
   */
  private index(tx: Tx, s: Statements, row: StoredItem): void {
    let item: Item;
    let text: string;
    try {
      item = JSON.parse(row.data) as Item;
      text = indexedText(item);
    } catch {
      // Rows older builds wrote may not match today's item shapes: not indexable, but the
      // item still shows in its transcript.
      return;
    }
    try {
      if (text) s.upsert.run(row.rowid, row.session_id, row.id, text);
      else s.remove.run(row.session_id, row.id);
    } catch {
      // The rowid is already another row's id (rowids renumbered by a manual VACUUM).
      indexItem(tx, row.session_id, item);
    }
  }

  private statements(): Statements {
    const c = this.db.$client;
    this.prepared ??= {
      pending: c.prepare("SELECT count(*) AS n FROM items WHERE rowid > ?"),
      read: c.prepare(
        "SELECT rowid, session_id, id, data FROM items WHERE rowid > ? ORDER BY rowid LIMIT ?",
      ),
      upsert: c.prepare(`
        INSERT INTO item_search (id, session_id, item_id, text) VALUES (?, ?, ?, ?)
        ON CONFLICT (session_id, item_id) DO UPDATE SET text = excluded.text
          WHERE item_search.text IS NOT excluded.text`),
      remove: c.prepare("DELETE FROM item_search WHERE session_id = ? AND item_id = ?"),
    };
    return this.prepared;
  }
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** The rowid of the last item the backfill has read; 0 before it has read any. */
function resumePoint(db: Db | Tx): number {
  return (
    db
      .select({ after: itemSearchBackfill.afterRowid })
      .from(itemSearchBackfill)
      .where(eq(itemSearchBackfill.id, 1))
      .get()?.after ?? 0
  );
}
