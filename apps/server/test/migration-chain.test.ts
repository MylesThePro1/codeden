import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { findMigrationsDir } from "../src/db/client";

/** One thing the schema has, as drizzle-kit writes it in a snapshot. */
interface Entry {
  entityType: string;
  name: string;
  table?: string;
}

const dir = findMigrationsDir();
const folders = readdirSync(dir)
  .filter((n) => /^\d{14}_/.test(n))
  .sort();
const newest = folders.at(-1) as string;
const HOW = "run `node scripts/db-snapshot.mjs`";

describe("migration snapshot", () => {
  it("is one file, in the newest migration", () => {
    const holders = folders.filter((n) => existsSync(join(dir, n, "snapshot.json")));
    expect(holders, HOW).toEqual([newest]);
  });

  it("describes what the migrations build", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = OFF");
    for (const n of folders) db.exec(readFileSync(join(dir, n, "migration.sql"), "utf8"));
    const { ddl } = JSON.parse(readFileSync(join(dir, newest, "snapshot.json"), "utf8")) as {
      ddl: Entry[];
    };
    const want = (type: string) => ddl.filter((e) => e.entityType === type);
    const names = (type: string) =>
      db
        .prepare(
          "select name from sqlite_master where type = ? and name not like 'sqlite_%' and name not like '%_fts%' escape '\\' order by name",
        )
        .all(type)
        .map((r) => String(r.name));

    const tables = names("table");
    expect(
      want("tables")
        .map((t) => t.name)
        .sort(),
      HOW,
    ).toEqual(tables);
    const columns = tables.flatMap((t) =>
      db
        .prepare(`select name from pragma_table_info('${t}')`)
        .all()
        .map((r) => `${t}.${r.name}`),
    );
    expect(
      want("columns")
        .map((c) => `${c.table}.${c.name}`)
        .sort(),
      HOW,
    ).toEqual(columns.sort());
    expect(
      want("indexes")
        .map((i) => i.name)
        .sort(),
      HOW,
    ).toEqual(names("index"));
  });
});
