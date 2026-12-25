import { z } from "zod";
import { Timestamp } from "./common";

/**
 * The read-only diagnostics report: cheap counts over the existing projections, with no
 * telemetry pipeline of its own. A tool call's duration is optional (some providers never
 * report one), so latency percentiles cover only the calls that did, and the coverage is
 * reported beside them: a percentile that silently dropped the rest would mislead.
 */

/** How many sessions one provider has (every session row, archived ones included). */
export const ProviderSessionCount = z.object({
  provider: z.string(),
  sessions: z.int().nonnegative(),
});
export type ProviderSessionCount = z.infer<typeof ProviderSessionCount>;

/** Tool-call latency over the calls that reported a duration. */
export const ToolLatencyStats = z.object({
  /** Tool calls that carried a duration, and every tool call in the log. */
  sampledCalls: z.int().nonnegative(),
  totalCalls: z.int().nonnegative(),
  /** `sampledCalls / totalCalls` (0 when there are no tool calls): how much the percentiles cover. */
  coverage: z.number().min(0).max(1),
  /** Nearest-rank percentiles in milliseconds; null when no call reported a duration. */
  p50Ms: z.int().nonnegative().nullable(),
  p90Ms: z.int().nonnegative().nullable(),
  p95Ms: z.int().nonnegative().nullable(),
});
export type ToolLatencyStats = z.infer<typeof ToolLatencyStats>;

/** `GET /api/diagnostics`: the counts read-model. Read-only; it changes nothing. */
export const DiagnosticsReport = z.object({
  generatedAt: Timestamp,
  sessionsByProvider: z.array(ProviderSessionCount),
  toolLatency: ToolLatencyStats,
});
export type DiagnosticsReport = z.infer<typeof DiagnosticsReport>;
