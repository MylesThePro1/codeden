#!/usr/bin/env node
// Keeps the one snapshot drizzle-kit generates against. Run it after a merge brings in other
// migrations: two branches each add a snapshot, and neither describes the merged schema.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const server = resolve(import.meta.dirname, "../apps/server");
const real = join(server, "drizzle");
const folders = (dir) =>
  readdirSync(dir)
    .filter((n) => /^\d{14}_/.test(n))
    .sort();

const scratch = mkdtempSync(join(tmpdir(), "codeden-drizzle-"));
try {
  cpSync(real, scratch, { recursive: true });
  const before = folders(scratch);
  const holders = before.filter((n) => existsSync(join(scratch, n, "snapshot.json")));
  for (const n of holders.slice(0, -1)) rmSync(join(scratch, n, "snapshot.json"));
  const run = spawnSync(
    process.execPath,
    [
      join(server, "node_modules/drizzle-kit/bin.cjs"),
      "generate",
      "--dialect",
      "sqlite",
      "--schema",
      "./src/db/schema-*.ts",
      "--out",
      scratch,
    ],
    { cwd: server, encoding: "utf8" },
  );
  if (run.status !== 0) throw new Error(run.stderr || run.stdout);
  const made = folders(scratch).filter((n) => !before.includes(n));
  const newest = before.at(-1);
  const source = made.length === 1 ? made[0] : holders.at(-1);
  if (!newest || !source) throw new Error("No snapshot to keep.");
  copyFileSync(join(scratch, source, "snapshot.json"), join(real, newest, "snapshot.json"));
  for (const n of before.slice(0, -1)) rmSync(join(real, n, "snapshot.json"), { force: true });
  if (made.length === 1) {
    console.log(
      "The snapshot was behind the schema by this SQL. Check a migration already has it:",
    );
    console.log(readFileSync(join(scratch, made[0], "migration.sql"), "utf8"));
  }
  console.log(`Kept one snapshot, in ${newest}.`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
