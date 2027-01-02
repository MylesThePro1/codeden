/**
 * `codeden db stats` and `codeden db maintain`: offline database inspection and upkeep.
 * Opens `<home>/codeden.db` directly (no migrations, no server) so it can run on a home that
 * is not serving. `maintain` refuses while a server or runner for the home is alive.
 */
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defaultSettings } from "@codeden/contracts";
import type { DatabaseStats, StorageChangeReport } from "@codeden/server";
import {
  compactEvents,
  databaseStats,
  drizzleDb,
  homePaths,
  pruneEvents,
  readLiveRunnerLock,
  SettingsStore,
} from "@codeden/server";
import { findRunningServer } from "./running";

export interface DbCommandOptions {
  json?: boolean;
  dryRun?: boolean;
  noVacuum?: boolean;
  noBackup?: boolean;
  includeChatHistory?: boolean;
  compactDays?: string;
  pruneDays?: string;
  backup?: string;
  /** The clock used for cutoffs and the default backup name (tests pass a fixed date). */
  now?: Date;
}

interface Attachment {
  file: string;
  bytes: number;
  durationMs: number;
}

interface VacuumResult {
  fileBytesBefore: number;
  fileBytesAfter: number;
  durationMs: number;
}

const DAY_MS = 86_400_000;

/** Bytes in a human-readable unit (KiB steps, "KB" label as elsewhere in the CLI). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unit]}`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** Prints a left-aligned table with right-aligned numeric columns (1-based indexes in `right`). */
function printTable(headers: string[], rows: string[][], right: number[] = []): void {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => {
        const width = widths[i] ?? 0;
        return right.includes(i) ? cell.padStart(width) : cell.padEnd(width);
      })
      .join("  ")
      .trimEnd();
  console.log(`  ${line(headers)}`);
  console.log(`  ${line(widths.map((w) => "-".repeat(w)))}`);
  for (const row of rows) console.log(`  ${line(row)}`);
}

/** Total bytes on disk for the database and its WAL. */
function databaseFileBytes(file: string): number {
  let total = 0;
  for (const name of [file, `${file}-wal`]) {
    if (existsSync(name)) total += statSync(name).size;
  }
  return total;
}

/**
 * Bytes of the database file alone. VACUUM writes its rewrite into the WAL first, so the file
 * plus its WAL says nothing about the result until the WAL is checkpointed on close.
 */
function mainFileBytes(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}

function parseDays(raw: string | undefined): { ok: true; days?: number } | { ok: false } {
  if (raw === undefined) return { ok: true };
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 3650) return { ok: false };
  return { ok: true, days };
}

/** Why `db maintain` must not run for this home now, or null when nothing is alive. */
async function maintenanceBlocker(home: string): Promise<string | null> {
  const paths = homePaths(home);
  const server = await findRunningServer(paths.serverLock);
  if (server) {
    return `CodeDen is running for this home (pid ${server.pid} on port ${server.port}). Stop it with \`codeden stop\` first.`;
  }
  const runner = readLiveRunnerLock(paths.runnerLock);
  if (runner) {
    return `The CodeDen runner is running for this home (pid ${runner.pid} on port ${runner.port}). Stop it with \`codeden stop\` first.`;
  }
  return null;
}

function printStats(file: string, stats: DatabaseStats): void {
  console.log(file);
  console.log(
    `File size ${formatBytes(stats.fileBytes)} · page size ${stats.pageSize} B · ${stats.pageCount} pages · freelist ${formatBytes(stats.freelistBytes)}`,
  );
  if (stats.objects.length === 0) {
    console.log("\nObjects: dbstat is not available in this SQLite build.");
  } else {
    console.log("\nObjects:");
    printTable(
      ["name", "type", "bytes", "pages"],
      stats.objects.map((o) => [o.name, o.type, formatBytes(o.bytes), String(o.pages)]),
      [2, 3],
    );
  }
  console.log("\nEvents by type:");
  if (stats.eventTypes.length === 0) {
    console.log("  (no events)");
    return;
  }
  printTable(
    ["type", "rows", "payload", "max payload"],
    stats.eventTypes.map((t) => [
      t.type,
      String(t.rows),
      formatBytes(t.payloadBytes),
      formatBytes(t.maxPayloadBytes),
    ]),
    [1, 2, 3],
  );
}

function printMaintain(opts: {
  file: string;
  dryRun: boolean;
  compactBefore: string;
  pruneBefore: string;
  includeChatHistory: boolean;
  compacted: StorageChangeReport;
  pruned: StorageChangeReport;
  backup: Attachment | null;
  backupSkipped: boolean;
  vacuum: VacuumResult | null;
  vacuumSkipped: boolean;
  fileBytesBefore: number;
  fileBytesAfter: number;
}): void {
  const { dryRun, compacted, pruned, backup, vacuum, fileBytesBefore, fileBytesAfter } = opts;
  console.log(`${opts.file}${dryRun ? " (dry run: nothing is written)" : ""}`);

  console.log(`\nCompacted events older than ${opts.compactBefore}:`);
  const compactRows = Object.entries(compacted.compacted).map(([type, change]) => [
    type,
    String(change.events),
    formatBytes(change.bytesBefore),
    formatBytes(change.bytesAfter),
  ]);
  if (compactRows.length === 0) {
    console.log("  (none)");
  } else {
    printTable(["type", "rows", "bytes before", "bytes after"], compactRows, [1, 2, 3]);
    console.log(
      `  total: ${compacted.events} rows, ${formatBytes(compacted.bytesBefore)} -> ${formatBytes(compacted.bytesAfter)} in ${formatDuration(compacted.durationMs)}`,
    );
  }

  console.log(`\nPruned events older than ${opts.pruneBefore}:`);
  const pruneRows = Object.entries(pruned.pruned).map(([type, rows]) => [type, String(rows)]);
  if (pruneRows.length === 0) {
    console.log("  (none)");
  } else {
    printTable(["type", "rows"], pruneRows, [1]);
    console.log(
      `  total: ${pruned.events} rows, ${formatBytes(pruned.bytesBefore)} removed in ${formatDuration(pruned.durationMs)}`,
    );
  }

  if (dryRun) {
    console.log("\nBackup: skipped (dry run)");
  } else if (backup) {
    console.log(
      `\nBackup: ${backup.file} (${formatBytes(backup.bytes)}) in ${formatDuration(backup.durationMs)}`,
    );
  } else if (opts.backupSkipped) {
    console.log("\nBackup: skipped (--no-backup)");
  }

  if (dryRun) {
    console.log("Vacuum: skipped (dry run)");
  } else if (vacuum) {
    console.log(
      `Vacuum: ${formatBytes(vacuum.fileBytesBefore)} -> ${formatBytes(vacuum.fileBytesAfter)} in ${formatDuration(vacuum.durationMs)}`,
    );
  } else if (opts.vacuumSkipped) {
    console.log("Vacuum: skipped (--no-vacuum)");
  }

  console.log(`\nFile size: ${formatBytes(fileBytesBefore)} -> ${formatBytes(fileBytesAfter)}`);
}

/**
 * `codeden db stats` or `codeden db maintain`. Returns the exit code: 0 ok, 1 refusal or
 * failure, 2 usage error.
 */
export async function dbCommand(
  home: string,
  subcommand: string | undefined,
  options: DbCommandOptions = {},
): Promise<number> {
  if (subcommand !== "stats" && subcommand !== "maintain") {
    console.error(
      "Usage: codeden db stats [--json] | codeden db maintain [--dry-run] [--include-chat-history] [--compact-days <n>] [--prune-days <n>] [--no-vacuum] [--no-backup] [--backup <file>] [--json]",
    );
    return 2;
  }
  const paths = homePaths(home);
  if (subcommand === "maintain") {
    const blocker = await maintenanceBlocker(home);
    if (blocker) {
      console.error(blocker);
      return 1;
    }
  }
  if (!existsSync(paths.db)) {
    console.error(`No database at ${paths.db}. Run CodeDen once for this home first.`);
    return 1;
  }

  const dryRun = options.dryRun ?? false;
  let includeChatHistory = options.includeChatHistory ?? false;
  let compactBefore = "";
  let pruneBefore = "";
  if (subcommand === "maintain") {
    const compact = parseDays(options.compactDays);
    const prune = parseDays(options.pruneDays);
    if (!compact.ok || !prune.ok) {
      console.error(
        "--compact-days and --prune-days must be whole numbers of days from 1 to 3650.",
      );
      return 2;
    }
    const settings = existsSync(paths.settings)
      ? SettingsStore.read(paths.settings)
      : defaultSettings();
    includeChatHistory = options.includeChatHistory ?? settings.storage.pruneChatHistory;
    const compactDays = compact.days ?? settings.storage.compactAfterDays;
    const pruneDays = prune.days ?? settings.storage.pruneAfterDays;
    if (pruneDays <= compactDays) {
      console.error(
        `--prune-days (${pruneDays}) must be greater than --compact-days (${compactDays}).`,
      );
      return 2;
    }
    const now = options.now ?? new Date();
    compactBefore = new Date(now.getTime() - compactDays * DAY_MS).toISOString();
    pruneBefore = new Date(now.getTime() - pruneDays * DAY_MS).toISOString();
  }

  const client = new DatabaseSync(paths.db);
  try {
    client.exec("PRAGMA busy_timeout = 5000;");
    const db = drizzleDb(client);

    if (subcommand === "stats") {
      const stats = databaseStats(db);
      if (options.json) console.log(JSON.stringify({ file: paths.db, ...stats }, null, 2));
      else printStats(paths.db, stats);
      return 0;
    }

    const fileBytesBefore = mainFileBytes(paths.db);
    let backup: Attachment | null = null;
    let backupSkipped = false;
    let vacuum: VacuumResult | null = null;
    let vacuumSkipped = false;
    const now = options.now ?? new Date();
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const backupFile = resolve(options.backup ?? join(home, "backups", `codeden-${stamp}.db`));

    if (dryRun) {
      backupSkipped = true;
      vacuumSkipped = true;
    } else if (options.noBackup) {
      backupSkipped = true;
    } else {
      if (existsSync(backupFile)) {
        console.error(`Backup file already exists: ${backupFile}`);
        return 1;
      }
      mkdirSync(dirname(backupFile), { recursive: true });
      const started = Date.now();
      try {
        client.exec(`VACUUM INTO '${backupFile.replace(/'/g, "''")}'`);
      } catch (error) {
        console.error(
          `Backup to ${backupFile} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return 1;
      }
      backup = {
        file: backupFile,
        bytes: statSync(backupFile).size,
        durationMs: Date.now() - started,
      };
    }

    const compacted = compactEvents(db, { before: compactBefore, includeChatHistory, dryRun });
    const pruned = pruneEvents(db, { before: pruneBefore, includeChatHistory, dryRun });

    if (!dryRun && !options.noVacuum) {
      const before = mainFileBytes(paths.db);
      const started = Date.now();
      client.exec("VACUUM;");
      vacuum = {
        fileBytesBefore: before,
        fileBytesAfter: mainFileBytes(paths.db),
        durationMs: Date.now() - started,
      };
    } else {
      vacuumSkipped = true;
    }
    const fileBytesAfter = mainFileBytes(paths.db);

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            file: paths.db,
            dryRun,
            compactBefore,
            pruneBefore,
            includeChatHistory,
            compacted,
            pruned,
            backup,
            vacuum,
            fileBytesBefore,
            fileBytesAfter,
          },
          null,
          2,
        ),
      );
    } else {
      printMaintain({
        file: paths.db,
        dryRun,
        compactBefore,
        pruneBefore,
        includeChatHistory,
        compacted,
        pruned,
        backup,
        backupSkipped,
        vacuum,
        vacuumSkipped,
        fileBytesBefore,
        fileBytesAfter,
      });
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    if (client.isOpen) client.close();
  }
}
