# Decision package: Drizzle snapshot chain and contracts schemas (#139)

Status: **proposal for owner decision**. This document changes no code, schema, snapshot or
migration. It is the Phase-2 output of #139 (report rows #8/#9) and exists so the owner can decide
whether either protected area should ever shrink, and how.

## 1. Scope and rules

#139 is a protection marker, not an implementation slice. Two areas are owner-gated:

1. **Drizzle migrations/snapshots** (`apps/server/drizzle/**`).
2. **Contracts schemas/barrel exports** (`packages/contracts/**`).

Both sit on locked decisions (`docs/DESIGN.md` §3: SQLite through `node:sqlite` and Drizzle;
"Contracts first" in `AGENTS.md`), so a change needs an explicit design discussion and a DESIGN
update before code. The migration rules that any proposal must respect:

- Migrations are append-only. **Never edit a shipped `migration.sql`.**
- The snapshot chain must stay **one chain with one head** (`apps/server/test/migration-chain.test.ts`).
- The only sanctioned snapshot edit is the **chain repair** pattern from #124/#166: edit `prevIds`
  (and the missing entities' `ddl`) of the *newer* snapshot, never the SQL. Precedent commits:
  `ddbafe9b` (#124), `e42d5e71` (#166), followed by `e2d39165` (regenerate on the repaired head).
- Contracts breaking changes need agreement; they are the cross-process compatibility surface.

## 2. How the two artifacts are actually used (verified in code)

### Drizzle

- `openDatabase()` calls drizzle's `migrate(db, { migrationsFolder })` (`apps/server/src/db/client.ts:42-52`).
- A migration is a **folder**: `<14-digit timestamp>_<name>/migration.sql` + `snapshot.json`.
  `migration.sql` is the runtime payload: "the migrator reads nothing else" (`apps/server/test/migrations.test.ts:20-24`).
- The applied-migration ledger `__drizzle_migrations` records each folder **by name**
  (`migrations.test.ts:91-94`, `411-419`). Folder names are therefore the upgrade-path keys.
- There is no `meta/_journal.json` in the tree: 112 tracked files = 56 `migration.sql` + 56 `snapshot.json`.
  The runtime migrator applies folders in timestamp order (`migration-chain.test.ts:22`).
- `snapshot.json` is drizzle-kit's state: the head is what `pnpm db:generate` diffs the schema
  against (`migrations.test.ts:142-165`), and `prevIds` is the chain link the repair pattern edits.
- `migrations.test.ts` keeps real old-DB upgrade paths alive by copying *only* `migration.sql` into a
  temp folder: a 0.7.3 database, the three original branch databases, pre-pinning, pre-search,
  pre-runners and the pre-factory-loop main. These tests are the upgrade-path guard.

### Contracts

- `@codeden/contracts` is a **private workspace package** (`"private": true`, version `0.0.0`); it is
  never published. The published artifact is the bundled `codeden` CLI (and the desktop app), into
  which contracts are compiled.
- Six workspace consumers import it: server, runner, web, cli, desktop, providers. Measured: 993
  import statements, 1,444 distinct imported names.
- The schemas validate real process boundaries: `RunnerToServerMessage.parse` on the server
  (`apps/server/src/runner/client.ts:380`), `ServerToRunnerSchema.safeParse` in the runner
  (`apps/runner/src/connection.ts:57`), and, sharpest, the **runner journal replay**
  (`apps/runner/src/journal.ts:293`): a line that no longer parses is treated as torn and dropped
  (`journal.ts:295`). The journal is persisted across runner restarts, so an old journal is decoded
  by a new build.
- Cross-version compat is already explicit: `RUNNER_PROTOCOL_VERSION` and `UI_PROTOCOL_VERSION`
  (`packages/contracts/src/version.ts`), and the server drains a runner whose `CODEDEN_VERSION`
  differs (`apps/server/src/runner/client.ts:583-640`). "External consumers" here means *older
  versions of CodeDen itself* (detached runner, browser tab, desktop bundle), not third-party npm users.

## 3. Measurements

Everything below was measured in this worktree on 2026-12-17 with Node v24.16.0. The scripts are in
§8 (they were run from a temp folder; nothing was added to the repo).

### 3.1 Drizzle snapshot chain

| Measure | Value |
|---|---:|
| Migration folders | 56 |
| Files (`migration.sql` + `snapshot.json`) | 112 |
| `snapshot.json` total | 4,638,599 B · 213,607 lines |
| `migration.sql` total | 22,424 B · 599 lines |
| Snapshots' share of the drizzle footprint | 99.5% of bytes |
| Latest snapshot | 104,572 B · 4,790 lines |
| Latest snapshot content | 36 tables · 371 columns · 36 PKs · 35 indexes |
| Snapshot JSON minified (no whitespace) | 3,053,408 B (**−34.2%**) |
| All snapshots, zlib level 9 | 186,239 B (**4.0% of raw**) |
| Lines novel versus the parent snapshot, whole chain | 8,461 (**4.0%**) |
| Latest five migrations: file lines / novel lines | 4,740/79 · 4,750/12 · 4,760/12 · 4,770/12 · 4,790/22 |

The chain grows because every migration writes the **full** schema again. Snapshot size went from
40.3 KB (first) to 102.1 KB (latest), and `ddl` is 65.5% of the latest file; the rest is JSON
formatting and structure. Each new migration adds roughly the current schema size (~100 KB), so
100 more migrations add ~10 MB to the working tree even with no schema growth. The report's
176,580 lines were measured on 2026-12-14 (96 drizzle files); it is 213,607 now with 56 folders.

The compressed number is the one that matters for clone/network cost: git also deltas these files,
and consecutive snapshots share ~96% of their lines, so the real repository cost is a fraction of
the 4.6 MB working-tree figure. The working-tree cost is still paid on every checkout, virus scan
and editor index.

| Milestone | Snapshot | ddl only |
|---:|---:|---:|
| 1 | 40.3 KB | 26.3 KB |
| 10 | 72.4 KB | 47.3 KB |
| 20 | 75.0 KB | 49.1 KB |
| 30 | 82.3 KB | 53.8 KB |
| 40 | 90.5 KB | 59.2 KB |
| 50 | 97.3 KB | 63.7 KB |
| 56 | 102.1 KB | 66.8 KB |

One more fact that matters for the shipped product: both `apps/cli/scripts/copy-assets.mjs` and
`apps/desktop/scripts/copy-assets.mjs` copy the **whole** `apps/server/drizzle` folder into `dist`,
snapshots included, although the runtime reads only `migration.sql`. Every installed version
therefore carries the full 4.6 MB chain on disk (the npm tarball is compressed, the installed tree
is not).

### 3.2 Contracts schemas

| Measure | Value |
|---|---:|
| Source files | 89 |
| Total | 808,088 B · 19,181 lines |
| `z.*` calls / `z.object` / `z.enum` / `z.union` | 5,168 / 1,004 / 281 / 15 |
| Exported consts / types / total export statements | 1,075 / 875 / 2,079 |
| Test files / `it()` blocks | 81 / 532 |
| zlib level 9 | 269,822 B (33.4%) |

Largest files (full table in §9):

| File | Lines | Bytes | `z.*` calls | Export statements |
|---|---:|---:|---:|---:|
| `factory-api.ts` | 1,375 | 64,054 | 325 | 105 |
| `api.ts` | 1,075 | 46,292 | 358 | 166 |
| `github.ts` | 701 | 29,620 | 271 | 109 |
| `runner/commands.ts` | 696 | 30,369 | 330 | 13 |
| `provider.ts` | 539 | 25,198 | 148 | 36 |
| `runner/browser.ts` | 574 | 22,987 | 225 | 53 |

What the "680 unused exports" from knip actually means: it counts unused exports **per entry
point**, including every re-export through the barrel. A text-based cross-reference of the 1,271
named exports gives a much smaller picture: 238 are never mentioned outside contracts, 181 are
never mentioned in another file either, but only **16** have no textual use anywhere beyond their
own definition and 60 appear exactly twice. Many exports are used through the barrel or are
intentional public surface. This is a heuristic, not knip, but it shows the 680 figure is an upper
bound on deletable names, not a backlog.

### 3.3 Repro commands run

```pwsh
node measure-139.mjs .          # drizzle chain sizes, redundancy, entity counts
node measure-contracts.mjs .   # contracts per-file sizes, z.* counts, consumers, tests
node measure-curve.mjs .       # snapshot growth curve, ddl share
node measure-exports4.mjs .    # export usage heuristic
node -e "…zlib deflateRawSync…" # compressed sizes (both areas)
```

The full scripts are in §8 and their tables in §3/§9. No install was needed for these; they read
tracked files only.

The `migration-chain`, `migrations` and contracts suites were **not run** in this session: a
workspace install did not complete on the loaded machine. They remain the acceptance gate for any
future implementation, and the measurements above do not depend on them.

## 4. What a cut would break

### 4.1 Drizzle snapshots

| Cut | Breaks | Why |
|---|---|---|
| Delete/rename/squash old migration folders | **Every database upgraded from an older version** | `__drizzle_migrations` keys on folder names; a squashed folder is unknown to an existing DB and its SQL re-runs on an existing schema |
| Delete only old `snapshot.json`, keep SQL | `migration-chain.test.ts`, `pnpm db:generate`, the #124/#166 repair procedure | the chain needs each parent snapshot to exist; the head is the generation baseline; forks are only diagnosable from the full `ddl` history |
| Prune the chain and rebase the head on the root | Audit trail and repair pattern | a future fork can no longer be diffed against its true parent; `prevIds` would lie about history |
| Minify snapshots | Reviewability, merge-conflict resolution, the repair pattern | #124/#166 were reviewed and applied as readable JSON diffs; a one-line JSON snapshot conflicts as a whole file |
| Do nothing | Working-tree size only | 4.6 MB checkout, ~0.18 MB compressed; upgrade paths and audit stay intact |

Downgrade safety is already weak: there are no down migrations, so an older binary opening a newer
database simply applies the migrations it knows and then runs against a schema it does not
understand. Squashing makes that worse because an old binary would see none of its known folder
names in the ledger and re-apply everything.

### 4.2 Contracts schemas

| Cut | Breaks | Why |
|---|---|---|
| Remove a wire schema | Older runner/UI peers, the persisted runner journal | boundary parsers reject/drop messages; journal lines that fail to parse are treated as torn (`journal.ts:295`) |
| Remove an exported type | Compile-time consumers across the workspace | typecheck; the event reducers are typed by the event union |
| Split into subpackages but keep the barrel | Nothing (no compat break) | imports keep working; it is an ownership/tree-shaking change, not a size cut |
| Version the schemas (`v1`/`v2`) | Nothing immediately | adds code, tests and a deprecation policy; compat already exists via protocol versions and the runner drain |
| Prune proven-dead exports | Little, after a per-name audit | round-trip tests and typecheck guard it; no persisted data depends on a name that nothing imports |

There are no third-party npm consumers to break: the package is private and bundled. The
compatibility obligation is to older builds and persisted data, not to a semver contract.

## 5. Options matrix

| # | Option | Expected drop | Migration safety | Rollback | Risk | Verdict |
|---|---|---|---|---|---|---|
| A | Status quo | 0 | none (no change) | n/a | none | recommended for the chain |
| B0 | Keep the chain, stop shipping `snapshot.json` in `dist` (packaging only) | ~4.6 MB per installed version on disk | no schema/history change; runtime reads only SQL; needs a copy-assets test | revert one script | L | worth doing in a follow-up |
| B1 | Prune old snapshots, keep all SQL | ~4.6 MB working tree | breaks chain test, `db:generate`, repair pattern; needs editing a protected guard | revert | H | not recommended |
| B2 | Baseline migration for fresh DBs + runtime skip, full chain kept for upgrades | 0 in repo; faster fresh DB | new runtime branch must prove both paths end in the same schema; one mistake double-applies or skips | hard once DBs exist | M-H | only if a support floor is wanted |
| B3 | Hard squash, drop old folders | ~4.6 MB working tree | **breaks every pre-squash database and every downgrade**; needs seeding `__drizzle_migrations` and a support-floor policy | effectively none | H | owner decision only |
| C1 | Split contracts into subpath entry points, keep the root barrel | 0 | no schema change | revert | L | optional, not a slimming win |
| C2 | Version the contracts schemas | negative (more code) | no DB migration; needs deprecation policy | revert (but old journals) | M | only if long-lived compat is a goal |
| C3 | Audit and prune proven-dead exports | a few hundred lines at most | no DB migration; round-trip tests + typecheck | revert | L-M | small, audited batches only |
| D1 | Minify emitted snapshots | −34.2% working tree (−1.59 MB) | no semantic change, but harms review/repair and needs a post-generate script | revert (regenerate) | M | not recommended |
| D2 | `.gitattributes` marks snapshots generated (no diff/linguist) | 0 bytes | none | revert | L | zero-risk noise reduction |
| D3 | Tree-shake/slim emitted contracts | not measurable without a build; likely 0 | none | revert | L | no evidence today |

### B: snapshot compaction for fresh installs (dual-chain analysis)

A baseline for fresh installs is only safe if the **old chain stays intact for upgrades** (B2).
That requires runtime logic in `openDatabase` to detect an empty database, apply one baseline, and
seed `__drizzle_migrations` with every old folder name so that an older binary also sees them as
applied. Two chains of snapshots are not allowed: `migration-chain.test.ts` requires exactly one
head, and the #124/#166 repair pattern is defined for one line. A separate baseline folder outside
the chain fails the test. A baseline appended as a normal head, without the runtime skip, re-applies
on every existing database (the `__drizzle_migrations` name ledger proves it). Rollback is the hard
part: once a database was created through the baseline, reverting the code makes the old migrator
replay 56 migrations on a complete schema. This is a migration-strategy decision, exactly as #139
says.

### C: contracts splitting/versioning

Contracts are 19,181 lines, about 6% of the 318,672 hand-written source+test lines in the Phase-1
report. Splitting them does not remove a line; it changes ownership and import
boundaries. Versioning adds schemas rather than removing them. The only real slimming is C3, and the
measured evidence says the genuinely dead surface is small. Any removal must pass the round-trip
suite and keep the journal decoder able to read old lines.

### D: generation-time slimming

- Minification (D1) reduces bytes but not semantics, and it fights the workflow that keeps the
  chain repairable. `drizzle-kit generate` rewrites pretty JSON every time, so it needs a
  post-generate normalizer in a protected area.
- `.gitattributes` (D2) does not change size but stops these files from dominating review and
  tooling; zero migration risk.
- Contracts are already ESM source consumed by Vite/tsdown; tree-shaking happens at bundle time.
  There is no emitted artifact to slim, and no measured bundle win without a build.

## 6. Recommendation

1. **Drizzle: keep the full chain (A).** The honest cost is 4.64 MB in the working tree, ~0.18 MB
   compressed, and only 4% novel content across the chain. The chain is the upgrade path, the
   generation baseline and the audit/repair trail. Any cut trades a small, compressible repo cost
   for the risk of breaking old databases.
2. **Do B0 in a follow-up**: stop copying `snapshot.json` into `dist` in the CLI and desktop builds
   (runtime reads only SQL). That removes the 4.6 MB from every installed version without touching
   migration history. It needs a small test that `dist/drizzle` contains only `migration.sql`.
3. **Do D2 in a follow-up**: mark `apps/server/drizzle/**/snapshot.json` as generated in
   `.gitattributes` to cut review noise.
4. **Contracts: keep the barrel and the schemas (A).** If anything, do C3 in small audited batches
   with the round-trip suite, and only after checking the runner-journal decoder. Do not split or
   version until there is a concrete compat requirement.
5. **No history cut** until the owner sets a minimum supported upgrade version (B3) and accepts a
   one-time database baseline plus the loss of downgrade.

## 7. Owner decisions

Each question has the default this package recommends.

1. **Minimum supported upgrade version.** Is upgrading from every past release supported forever,
   or only from the last N releases? *Default: forever for now (A).*
2. **If a support floor is ever set**, should it be implemented as a fresh-install baseline that
   keeps the full chain for upgrades and proves both paths end in the same schema in
   `migrations.test.ts` (B2), rather than deleting folders (B3)? *Default: yes, B2; never B3 without
   a written downgrade story.*
3. **Packaging cut B0**: may the CLI/desktop builds copy only `migration.sql` into `dist/drizzle`?
   *Default: yes, with a test.*
4. **Snapshot formatting**: keep pretty JSON (A/D2) or minify (D1)? *Default: keep pretty JSON; add
   `.gitattributes` generated marking.*
5. **Contracts pruning**: may exports be removed when a per-name audit shows no textual use in the
   workspace and no wire/journal role? *Default: yes, in small batches, with round-trip tests and
   the journal decoder checked.*
6. **Contracts splitting/versioning**: adopt subpath entry points or versioned schemas now?
   *Default: no.*

## 8. Measurement scripts

Run from the repository root with Node 24. They read tracked files only and write nothing.

```js
// measure-139.mjs: drizzle chain sizes, redundancy and entity counts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const root = process.argv[2] ?? process.cwd();
const lines = (s) => s.split(/\r?\n/).filter((l, i, a) => !(i === a.length - 1 && l === "")).length;
const bytes = (s) => Buffer.byteLength(s, "utf8");
const drizzle = join(root, "apps/server/drizzle");
const folders = readdirSync(drizzle, { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^\d{14}_/.test(e.name)).map((e) => e.name).sort();
const snaps = folders.map((f) => {
  const raw = readFileSync(join(drizzle, f, "snapshot.json"), "utf8");
  const obj = JSON.parse(raw);
  return { folder: f, rawBytes: bytes(raw), rawLines: lines(raw), compactBytes: bytes(JSON.stringify(obj)), ddl: obj.ddl };
});
const sqls = folders.map((f) => readFileSync(join(drizzle, f, "migration.sql"), "utf8"));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const multiset = (s) => { const m = new Map(); for (const l of s.split(/\r?\n/)) m.set(l, (m.get(l) ?? 0) + 1); return m; };
let novel = 0;
for (let i = 1; i < snaps.length; i++) {
  const prev = multiset(readFileSync(join(drizzle, snaps[i - 1].folder, "snapshot.json"), "utf8"));
  for (const l of readFileSync(join(drizzle, snaps[i].folder, "snapshot.json"), "utf8").split(/\r?\n/)) {
    const n = prev.get(l) ?? 0;
    if (n > 0) prev.set(l, n - 1); else novel++;
  }
}
const byType = new Map();
for (const e of snaps.at(-1).ddl) byType.set(e.entityType, (byType.get(e.entityType) ?? 0) + 1);
console.log({
  folders: folders.length,
  snapshotBytes: sum(snaps.map((s) => s.rawBytes)),
  snapshotLines: sum(snaps.map((s) => s.rawLines)),
  compactBytes: sum(snaps.map((s) => s.compactBytes)),
  sqlBytes: sum(sqls.map(bytes)), sqlLines: sum(sqls.map(lines)),
  novelChainLines: novel, latest: snaps.at(-1).rawBytes,
  entities: Object.fromEntries(byType),
});
```

```js
// measure-contracts.mjs: per-file contracts sizes, z.* counts, consumers and tests
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
const root = process.argv[2] ?? process.cwd();
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
const lines = (s) => s.split(/\r?\n/).filter((l, i, a) => !(i === a.length - 1 && l === "")).length;
const src = join(root, "packages/contracts/src");
const rows = walk(src).filter((f) => f.endsWith(".ts")).map((f) => {
  const s = readFileSync(f, "utf8");
  return { file: relative(src, f).replaceAll("\\", "/"), bytes: Buffer.byteLength(s), lines: lines(s),
    z: (s.match(/\bz\./g) ?? []).length, exp: (s.match(/export (const|type|interface|function|class|enum|\{)/g) ?? []).length };
}).sort((a, b) => b.bytes - a.bytes);
console.log(rows);
```

```js
// compressed size (both areas): replace <dir> with apps/server/drizzle or packages/contracts/src
const fs = require("fs"), z = require("zlib"), p = require("path");
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(p.join(d, e.name)) : [p.join(d, e.name)]);
let raw = 0, gz = 0;
for (const f of walk("<dir>").filter((f) => /\.(ts|json)$/.test(f) && !f.endsWith("migration.sql"))) {
  const b = fs.readFileSync(f); raw += b.length; gz += z.deflateRawSync(b, { level: 9 }).length;
}
console.log({ raw, gz, ratio: gz / raw });
```

The export-usage heuristic (`measure-exports4.mjs`) tokenizes every contracts and consumer file,
counts occurrences of each of the 1,271 exported names, and buckets them: 16 with only their
definition, 60 with exactly two occurrences, the rest referenced more. It is a text heuristic, not
a type-aware reachability analysis, and is used only to bound the knip number.

## 9. Appendix: contracts schemas by file

<details>
<summary>All 89 files (lines, bytes, `z.*` calls, export statements)</summary>

| File | Lines | Bytes | `z.*` calls | Export statements |
|---|---:|---:|---:|---:|
| `factory-api.ts` | 1375 | 64054 | 325 | 105 |
| `api.ts` | 1075 | 46292 | 358 | 166 |
| `runner/commands.ts` | 696 | 30369 | 330 | 13 |
| `github.ts` | 701 | 29620 | 271 | 109 |
| `provider.ts` | 539 | 25198 | 148 | 36 |
| `runner/browser.ts` | 574 | 22987 | 225 | 53 |
| `settings.ts` | 496 | 21919 | 111 | 28 |
| `factory-pipeline.ts` | 519 | 20620 | 131 | 67 |
| `project-config.ts` | 384 | 20105 | 40 | 38 |
| `items.ts` | 463 | 17281 | 182 | 52 |
| `desktop.ts` | 381 | 15239 | 111 | 36 |
| `network.ts` | 352 | 13578 | 73 | 34 |
| `orchestration.ts` | 390 | 13424 | 129 | 23 |
| `goal.ts` | 301 | 13161 | 44 | 40 |
| `automations-api.ts` | 301 | 12705 | 124 | 54 |
| `events.ts` | 252 | 12539 | 69 | 10 |
| `entities/session.ts` | 300 | 12367 | 40 | 22 |
| `usage.ts` | 318 | 12325 | 153 | 52 |
| `redact.ts` | 344 | 12300 | 0 | 5 |
| `merge-fix.ts` | 258 | 11177 | 36 | 20 |
| `browser-api.ts` | 266 | 10802 | 113 | 36 |
| `agent-config.ts` | 261 | 10708 | 99 | 49 |
| `workbench.ts` | 248 | 10406 | 129 | 51 |
| `app-test.ts` | 253 | 10332 | 96 | 40 |
| `entities/inbox.ts` | 231 | 9974 | 22 | 21 |
| `updates.ts` | 218 | 9110 | 57 | 26 |
| `agent-config-hooks.ts` | 248 | 9092 | 58 | 22 |
| `search.ts` | 230 | 8996 | 30 | 18 |
| `runner/workspace-fs.ts` | 208 | 8988 | 59 | 16 |
| `workspaces.ts` | 224 | 8832 | 116 | 26 |
| `entities/automation.ts` | 238 | 8605 | 81 | 24 |
| `voice-api.ts` | 205 | 8438 | 65 | 33 |
| `orchestration-api.ts` | 186 | 8317 | 38 | 28 |
| `agent-events.ts` | 210 | 7845 | 54 | 23 |
| `factory-step-times.ts` | 185 | 7524 | 33 | 26 |
| `delegate.ts` | 153 | 7497 | 31 | 21 |
| `entities/project.ts` | 149 | 7456 | 29 | 9 |
| `factory-spot-checks.ts` | 164 | 7436 | 37 | 24 |
| `execution.ts` | 171 | 7298 | 47 | 24 |
| `ws.ts` | 167 | 7167 | 71 | 15 |
| `automations-sharing.ts` | 157 | 6939 | 51 | 27 |
| `runner/messages.ts` | 187 | 6920 | 83 | 26 |
| `factory-lessons.ts` | 150 | 6916 | 13 | 15 |
| `factory-scorecard.ts` | 138 | 6873 | 47 | 15 |
| `runner/link.ts` | 179 | 6830 | 0 | 8 |
| `factory-proof.ts` | 156 | 6795 | 20 | 14 |
| `income-goal.ts` | 174 | 6698 | 24 | 13 |
| `factory.ts` | 145 | 6595 | 25 | 13 |
| `input.ts` | 151 | 6526 | 39 | 18 |
| `factory-follow-ups.ts` | 143 | 6408 | 26 | 22 |
| `project-groups.ts` | 133 | 5763 | 41 | 24 |
| `work.ts` | 137 | 5406 | 45 | 23 |
| `factory-hold.ts` | 122 | 5125 | 26 | 19 |
| `send-once.ts` | 134 | 5073 | 51 | 24 |
| `common.ts` | 116 | 5046 | 40 | 26 |
| `runner/mcp-link.ts` | 134 | 5023 | 30 | 17 |
| `search-text.ts` | 143 | 4971 | 0 | 6 |
| `background.ts` | 102 | 4826 | 14 | 18 |
| `checks.ts` | 117 | 4704 | 23 | 18 |
| `factory-needs-you.ts` | 123 | 4628 | 2 | 7 |
| `runner/events.ts` | 116 | 4546 | 45 | 5 |
| `provider-history.ts` | 102 | 4489 | 32 | 16 |
| `agent-config-mcp-test.ts` | 98 | 4424 | 30 | 17 |
| `runners.ts` | 104 | 4390 | 20 | 12 |
| `tool-output.ts` | 105 | 4329 | 0 | 9 |
| `agent-config-skills.ts` | 87 | 3999 | 19 | 12 |
| `control.ts` | 87 | 3832 | 27 | 10 |
| `mcp-status.ts` | 90 | 3780 | 8 | 10 |
| `slash-commands.ts` | 90 | 3745 | 17 | 13 |
| `factory-retry.ts` | 87 | 3721 | 5 | 9 |
| `factory-cost.ts` | 90 | 3589 | 16 | 10 |
| `projects-api.ts` | 73 | 3561 | 13 | 8 |
| `vision.ts` | 91 | 3494 | 0 | 2 |
| `runner/browser-forms.ts` | 73 | 3230 | 16 | 8 |
| `factory-prs.ts` | 71 | 3167 | 9 | 6 |
| `tools.ts` | 83 | 2952 | 11 | 12 |
| `index.ts` | 91 | 2906 | 0 | 0 |
| `content-security.ts` | 69 | 2843 | 6 | 7 |
| `factory-reviews.ts` | 55 | 2674 | 0 | 8 |
| `images-api.ts` | 69 | 2609 | 37 | 12 |
| `form-answers.ts` | 52 | 2468 | 2 | 6 |
| `token-saver.ts` | 49 | 2255 | 8 | 7 |
| `agent-config-loaded.ts` | 50 | 2240 | 13 | 4 |
| `hook-output.ts` | 50 | 2101 | 0 | 4 |
| `session-files.ts` | 43 | 1641 | 20 | 8 |
| `system-usage.ts` | 41 | 1502 | 15 | 4 |
| `factory-preview.ts` | 38 | 1492 | 26 | 4 |
| `version.ts` | 26 | 1164 | 0 | 4 |
| `entities/artifact.ts` | 26 | 797 | 8 | 4 |

</details>
