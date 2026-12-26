import type { DiagnosticsReport, ProviderSessionCount, ToolLatencyStats } from "@codeden/contracts";
import { asc, count, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { items, sessions } from "../../db/schema";

/**
 * The diagnostics read-model: session counts by provider, and tool-call latency over the
 * calls that reported a duration. Both are read straight from the projections; nothing is
 * recorded, sampled or sent anywhere.
 */
export class DiagnosticsService {
  constructor(private readonly db: Db) {}

  report(now: Date = new Date()): DiagnosticsReport {
    return {
      generatedAt: now.toISOString(),
      sessionsByProvider: this.sessionsByProvider(),
      toolLatency: this.toolLatency(),
    };
  }

  private sessionsByProvider(): ProviderSessionCount[] {
    return this.db
      .select({ provider: sessions.provider, n: count() })
      .from(sessions)
      .groupBy(sessions.provider)
      .orderBy(asc(sessions.provider))
      .all()
      .map((row) => ({ provider: row.provider, sessions: row.n }));
  }

  private toolLatency(): ToolLatencyStats {
    // Only the duration leaves SQLite; the whole item payload would be large for a long log.
    const rows = this.db
      .select({ durationMs: sql<number | null>`json_extract(${items.data}, '$.durationMs')` })
      .from(items)
      .where(eq(items.kind, "tool_call"))
      .all();
    const durations = rows.flatMap((row) =>
      typeof row.durationMs === "number" && Number.isFinite(row.durationMs) && row.durationMs >= 0
        ? [row.durationMs]
        : [],
    );
    durations.sort((a, b) => a - b);
    const totalCalls = rows.length;
    const sampledCalls = durations.length;
    return {
      sampledCalls,
      totalCalls,
      coverage: totalCalls === 0 ? 0 : sampledCalls / totalCalls,
      p50Ms: nearestRank(durations, 50),
      p90Ms: nearestRank(durations, 90),
      p95Ms: nearestRank(durations, 95),
    };
  }
}

/**
 * The nearest-rank percentile of an ascending list: the smallest value at or above `p`% of
 * the samples. Null for an empty list (there is no latency to report, not a zero one).
 */
export function nearestRank(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] ?? null;
}
