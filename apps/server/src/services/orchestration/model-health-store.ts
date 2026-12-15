import { retryOnDatabaseBusy } from "../../db/busy";
import type { Db } from "../../db/client";
import { modelHealth } from "../../db/schema";
import type { ModelHealthRecord, ModelHealthStorePort } from "./model-health";

/**
 * The `model_health` table behind the health registry (#80), written directly like
 * `provider_backoffs`: operational state, read back at start so a restart keeps each bench.
 */
export class ModelHealthStore implements ModelHealthStorePort {
  constructor(private readonly db: Db) {}

  all(): ModelHealthRecord[] {
    return this.db
      .select()
      .from(modelHealth)
      .all()
      .map(
        (row): ModelHealthRecord => ({
          ...row,
          state: row.state as ModelHealthRecord["state"],
          model: row.model || null,
        }),
      );
  }

  put(record: ModelHealthRecord): void {
    const row = {
      provider: record.provider,
      model: record.model ?? "",
      state: record.state,
      benchedUntil: record.benchedUntil,
      consecutiveFailures: record.consecutiveFailures,
      lastFailureAt: record.lastFailureAt,
      lastProbeAt: record.lastProbeAt,
      lastProbeOk: record.lastProbeOk,
      reason: record.reason,
      updatedAt: record.updatedAt,
    };
    retryOnDatabaseBusy(() =>
      this.db
        .insert(modelHealth)
        .values(row)
        .onConflictDoUpdate({
          target: [modelHealth.provider, modelHealth.model],
          set: {
            state: row.state,
            benchedUntil: row.benchedUntil,
            consecutiveFailures: row.consecutiveFailures,
            lastFailureAt: row.lastFailureAt,
            lastProbeAt: row.lastProbeAt,
            lastProbeOk: row.lastProbeOk,
            reason: row.reason,
            updatedAt: row.updatedAt,
          },
        })
        .run(),
    );
  }
}
