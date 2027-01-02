import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";
import { fillStepSpans } from "../services/factory/step-spans";
import { retryOnDatabaseBusy } from "./busy";
import * as schema from "./schema";

export type Db = ReturnType<typeof createDrizzle>;

function createDrizzle(client: DatabaseSync) {
  return drizzle({ client });
}

/** A drizzle handle over an already-open client, without opening or migrating it. */
export function drizzleDb(client: DatabaseSync): Db {
  return createDrizzle(client);
}

/** Locate the drizzle migrations folder in dev (`apps/server/drizzle`) or a bundle (`dist/drizzle`). */
export function findMigrationsDir(explicit?: string): string {
  const here = import.meta.dirname;
  const candidates = [
    explicit,
    resolve(here, "../../drizzle"),
    resolve(here, "drizzle"),
    resolve(here, "../drizzle"),
  ].filter((c): c is string => Boolean(c));
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error(`Drizzle migrations not found (looked in ${candidates.join(", ")})`);
  return found;
}

export interface Database {
  db: Db;
  client: DatabaseSync;
  close(): void;
}

/**
 * Open (or create) the SQLite database in WAL mode and apply pending migrations. A projection
 * added by a migration is filled from the log here, before anything can append (the factory's
 * step history, `fillStepSpans`). Transcript items the search index hasn't seen are indexed
 * later, in the background (`SearchBackfill`).
 */
export function openDatabase(file: string, migrationsDir?: string): Database {
  const client = new DatabaseSync(file);
  // `busy_timeout` first: every later statement (including setting WAL) waits on another
  // process holding the file instead of failing at open.
  client.exec("PRAGMA busy_timeout = 5000;");
  client.exec("PRAGMA journal_mode = WAL;");
  client.exec("PRAGMA synchronous = NORMAL;");
  client.exec("PRAGMA foreign_keys = ON;");
  const db = createDrizzle(client);
  retryOnDatabaseBusy(() => migrate(db, { migrationsFolder: findMigrationsDir(migrationsDir) }));
  fillStepSpans(db);
  return {
    db,
    client,
    close: () => {
      if (client.isOpen) client.close();
    },
  };
}

export { schema };
