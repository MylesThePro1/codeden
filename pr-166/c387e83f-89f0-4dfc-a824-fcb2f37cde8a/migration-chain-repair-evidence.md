# Migration chain fork repair — evidence

Base: origin/main at 114ead36473837809f212c9add51a8844c793965 (fetched; HEAD == origin/main before repair)
53 drizzle folders enumerated (id/prevIds parsed from every snapshot.json).

## Before
- Heads (2): 20261215053855_cute_lizard (6184b62e-b820-4b6a-90e0-e95e6c8a8584),
  20261216025257_slimy_whirlwind (2e72ea69-363c-47e7-a949-be8c07709d60)
- Fork point: 20261215001217_misty_tempest (6a43d45c-e00c-4bd3-99ad-1283697d779f), children:
  - 20261215024749_chilly_randall -> 20261215042451_breezy_tarot -> 20261215053855_cute_lizard
  - 20261215042622_majestic_strong_guy -> 20261216025257_slimy_whirlwind
  (majestic_strong_guy is also from PR #161; the brief's expected direct slimy<-cute relink
   generalized to a full timestamp-order linearization, as the chain test requires parent < child.)
- Baseline migration-chain.test.ts: 1 failed / 5 passed — "the chain forks after
  20261215001217_misty_tempest into ...chilly_randall, ...majestic_strong_guy" + "2 heads".

## Repair (snapshots only; no migration.sql changed — sha256 of all 6 relevant
migration.sql files identical before/after; git diff touches only 3 snapshot.json files)
Linear chain by folder timestamp, each changed snapshot keeps its own id:
- majestic_strong_guy: prevIds misty(6a43d45c…) -> breezy(5d101ff6…);
  ddl 452 -> 465 (+13: model_health table/10 cols/pk from chilly, sessions.pr_watch from breezy,
  inserted at their canonical neighbour positions in breezy's ddl; #124 pattern)
- cute_lizard: prevIds breezy -> majestic(dec56455…);
  ddl 463 -> 473 (+10: app_test_runs table/7 cols/index/pk from majestic)
- slimy_whirlwind: prevIds majestic -> cute(6184b62e…);
  ddl 453 -> 474 (+21: model_health 12 + sessions.pr_watch 1 + project_groups 8, cute-lineage)
Final ddl 474 = distinct union of all six lineage snapshots (442 misty + 12 chilly + 1 breezy
+ 10 majestic + 8 cute + 1 slimy); no duplicates (exact-entry and entity-identity checks).
git diff: 3 files, 429 insertions, 3 deletions (the 3 prevIds lines only).

## After
- Heads (1): 20261216025257_slimy_whirlwind. Single linear chain in timestamp order:
  …misty_tempest -> chilly_randall -> breezy_tarot -> majestic_strong_guy -> cute_lizard -> slimy_whirlwind

## Verification
1. `pnpm db:generate` -> "No schema changes, nothing to migrate 😴" (no new folder created;
   git status unchanged by the run). No schema drift beyond the fork repair.
2. `pnpm --filter @codeden/server exec drizzle-kit check` -> "Everything's fine 🐶🔥"
3. `vitest run test/migration-chain.test.ts test/migrations.test.ts` -> 2 files, 22/22 passed.
4. Fresh-DB apply audit (node:sqlite, all 53 migration.sql applied sequentially in timestamp
   order to an in-memory DB; final snapshot ddl vs sqlite_master/PRAGMA table_info/index_list/index_info):
   - tables: snapshot 36 == DB 36 (snapshot ⊆ DB; DB-only extras are inherent non-snapshot objects:
     item_search_fts + its 3 FTS shadow tables + sqlite_sequence)
   - columns: 367 snapshot columns — 0 problems (type, notNull, default, generated all match
     PRAGMA table_info for every column of every snapshot table)
   - primary keys: 0 problems (per-table PK column lists/order match)
   - indexes: snapshot 35 == DB explicit indexes 35 — 0 problems (table, unique, columns, WHERE)
   - DB-only non-snapshot objects (created by shipped SQL, present before the fork too):
     3 FTS triggers (item_search_ad/ai/au), 32 sqlite_autoindex_* (sql NULL), FTS shadows above.
   Intermediate audits at each repaired snapshot also exact (0 column/PK/index problems):
   - up to breezy_tarot: 50 folders, snapshot ddl 455, tables 34, indexes 33
   - up to majestic_strong_guy: 51 folders, snapshot ddl 465, tables 35, indexes 34
   - up to cute_lizard: 52 folders, snapshot ddl 473, tables 36, indexes 35
   - full: 53 folders, snapshot ddl 474, tables 36, indexes 35
5. `pnpm --filter @codeden/server run typecheck` -> pass (tsc --noEmit, no errors).
