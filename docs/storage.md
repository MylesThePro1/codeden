# Database storage

CodeDen keeps everything in one SQLite file, `<home>/codeden.db` (in `~/.codeden/` unless `CODEDEN_HOME` says otherwise). Most of it is the append-only `events` log: many event types only record history that the tables written with them already hold, so most of the file can be compacted and pruned without losing any conversation, report or project state.

## What fills the database

A real 16 GB home (`codeden.db` at 15.9 GB, 16.3 GB with the WAL) breaks down by table as follows.

| Table | Size | Share | Holds |
|---|---|---|---|
| `events` | 12.56 GB | ~79% | The append-only event log (15.2 M rows) |
| `items` | 1.62 GB | ~10% | The readable transcript: messages, tool calls, replies |
| `events_session_seq` | 0.83 GB | ~5% | Index over `events` by session and sequence |
| `events_type` | 0.47 GB | ~3% | Index over `events` by type |

The rest (other tables and indexes, freelist) makes up the remainder. Payload bytes in `events` are dominated by a few types:

| Event type | Rows | Payload bytes | Share |
|---|---|---|---|
| `agent.usage.updated` | 8,710,817 | 2.54 GB | 26.8% |
| `session.updated` | 1,326,084 | 2.41 GB | 25.4% |
| `agent.item.delta` | 3,217,259 | 1.61 GB | 17.0% |
| `agent.item.completed` | 644,817 | 1.28 GB | 13.5% |
| `factory.item.updated` | 205,329 | 748 MB | 7.9% |
| `agent.item.started` | 488,790 | 372 MB | 3.9% |
| `message.queued` | 218,879 | 258 MB | 2.7% |
| `background.completed` | 425 | 47 MB | ~0% (avg 110 KB, max 1.2 MB) |

## What is compacted and pruned

Events come in two tiers:

- **Redundant events** — `agent.usage.updated`, `session.updated`, `agent.item.delta`, `message.queued`, `message.dequeued`, `factory.item.updated`, `factory.loop.updated`, `background.completed`, `notice.delivered`. The projections saved in the same transaction (`sessions`, `items`, `usage_ledger`, `factory_items`, `inbox_items`) hold their current state, so old rows of these types are only history.
- **Chat events** — `agent.item.started`, `agent.item.updated`, `agent.item.completed`, `agent.turn.started`, `agent.turn.completed`, `agent.turn.failed`, `agent.turn.interrupted`, `agent.thread.started`, `agent.session.updated`. These are the conversation itself.

Aged events are handled in two steps:

1. **Compaction** replaces an event's payload with `{"compacted":true,"bytes":N}`, where `N` is the original payload's size in bytes. The row stays in place (same sequence number, session, type and time), so the log's ordering and the replay source are intact.
2. **Pruning** deletes compacted rows older than the prune cutoff.

**Chats are never deleted unless you opt in.** Without `pruneChatHistory`, chat events are left alone entirely, and the `items` table — the readable transcript — is never deleted by this upkeep at all. Only the redundant event payloads are compacted and pruned automatically.

Compaction and pruning run in small batches (about 5,000 rows per transaction), so a large database is never held in one long transaction.

### One payload's size limit

An event row stores at most `maxEventPayloadBytes` of JSON. A larger payload is saved with its longest strings shortened (`… [truncated N characters]`) until it fits; the projections written from that event still receive the full payload. This bounds new rows on the write path; it does not touch existing rows.

## Settings

The `storage` section of `<home>/settings.json` (all fields optional; defaults shown):

| Setting | Default | Meaning |
|---|---|---|
| `autoMaintain` | `true` | Run compaction and pruning in the background shortly after the server starts, then once a day |
| `compactAfterDays` | `7` | Days after which a redundant event's payload is replaced by the stub |
| `pruneAfterDays` | `90` | Days after which a compacted event row is deleted |
| `pruneChatHistory` | `false` | Also compact and prune chat events (item, turn, session snapshots); off keeps them |
| `maxEventPayloadBytes` | `262144` (256 KiB) | Largest payload one event row stores; larger ones are truncated to fit (4096 to 16 MiB) |

`pruneAfterDays` must be greater than `compactAfterDays`; values that don't satisfy this are rejected when the settings are saved. Setting `autoMaintain` to `false` leaves all upkeep to the offline command below.

## Offline maintenance

The CLI works on the database directly and needs no running server for `stats`:

```sh
codeden db stats [--home <dir>] [--json]
codeden db maintain [--home <dir>] [--dry-run] [--include-chat-history]
                    [--compact-days <n>] [--prune-days <n>] [--no-vacuum] [--no-backup]
                    [--backup <file>] [--json]
```

`codeden db stats` prints the file size, page size, freelist space and per-table sizes, then the events count and payload bytes per type, largest first:

```
$ codeden db stats
Database   ~/.codeden/codeden.db
File       15.9 GB   (page 4096 B, 4166848 pages, 12 MB freelist)

Table                              Size
events                            12.56 GB
items                              1.62 GB
...

Events
type                              Rows   Payload
agent.usage.updated          8710817   2.54 GB
session.updated              1326084   2.41 GB
...
```

`codeden db maintain` runs the same upkeep the background service does, with the cutoffs from `settings.json` unless `--compact-days` or `--prune-days` overrides them: it **refuses while a server for that home is alive**, **backs up** with `VACUUM INTO` to `<home>/backups/codeden-<timestamp>.db` (unless `--no-backup` or `--backup <file>`), **compacts then prunes**, **runs `VACUUM`** unless `--no-vacuum`, and prints rows touched and bytes before and after per type.

```
$ codeden db maintain
Backup     ~/.codeden/backups/codeden-20270101-120000.db (15.9 GB, 41 s)
Compacted  9,124,330 events   7.96 GB -> 0.35 GB
Pruned     8,510,214 events
VACUUM     15.9 GB -> 3.41 GB (38 s)
```

`--dry-run` reports what would be compacted and pruned without changing anything; `--include-chat-history` also handles chat events (chat history older than the prune cutoff is deleted); `--json` prints the same figures as JSON.

### Before you run it

- **Stop the server** first. `maintain` refuses while a server is alive; quit CodeDen (and any remote runner using that home) before running it.
- **Keep a backup** until you're satisfied with the result. `maintain` takes one by default with `VACUUM INTO`, before touching a row.
- **Run `VACUUM`** (the default) to actually shrink the file: without it, deleted pages stay in the freelist and the file size doesn't drop.
- **Don't delete the WAL or SHM files** beside `codeden.db`; closing the server folds them in.
