import type { Settings } from "@codeden/contracts";
import type { Db } from "../../db/client";
import { compactEvents, pruneEvents, type StorageChangeReport } from "./maintenance";

export interface StorageMaintenanceOptions {
  log?: (message: string) => void;
  now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long after start the background upkeep first runs. */
const FIRST_RUN_DELAY_MS = 60_000;

/**
 * Applies the `storage` settings to a database: compacts the payloads of old redundant events,
 * then prunes past `pruneAfterDays`. Returns `null` when `autoMaintain` is off.
 */
export function maintainFromSettings(
  db: Db,
  settings: Settings,
  opts: StorageMaintenanceOptions = {},
): { compacted: StorageChangeReport; pruned: StorageChangeReport } | null {
  const storage = settings.storage;
  if (!storage.autoMaintain) return null;
  const now = (opts.now ?? (() => new Date()))().getTime();
  const compacted = compactEvents(db, {
    before: new Date(now - storage.compactAfterDays * DAY_MS).toISOString(),
    includeChatHistory: storage.pruneChatHistory,
  });
  const pruned = pruneEvents(db, {
    before: new Date(now - storage.pruneAfterDays * DAY_MS).toISOString(),
    includeChatHistory: storage.pruneChatHistory,
  });
  opts.log?.(describe("compacted", compacted));
  opts.log?.(describe("pruned", pruned));
  return { compacted, pruned };
}

function describe(verb: string, report: StorageChangeReport): string {
  return `storage: ${verb} ${report.events} events (${report.bytesBefore} -> ${report.bytesAfter} bytes) in ${report.durationMs} ms`;
}

/** Background runner: once shortly after start and then every 24 h. `stop()` cancels. */
export class StorageMaintenance {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;

  constructor(
    private readonly db: Db,
    private readonly settings: () => Settings,
    private readonly opts: StorageMaintenanceOptions = {},
  ) {}

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.schedule(FIRST_RUN_DELAY_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try {
        maintainFromSettings(this.db, this.settings(), this.opts);
      } catch (error: unknown) {
        this.opts.log?.(`storage: maintenance failed: ${String(error)}`);
      }
      this.schedule(DAY_MS);
    }, delayMs);
    this.timer.unref();
  }
}
