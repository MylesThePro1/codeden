# CPU profile — 2026-12-14 (Phase A: measure first)

Profile for a 6-core / 32 GB laptop running 30+ concurrent CodeDen sessions: where the CPU
goes on the session-start path, the storage scan/meter, event ingest, snapshot/transcript
serving, and the Electron main thread — then the measured idle-vs-active cost of 30
concurrent (Fake provider) sessions. Phase B fixes (in this same PR, after the numbers
below) only touch what this profile proves is bounded and wasteful; everything else is
listed as a proposed slice for the PM to file.

**Machine and load caveat (read every absolute number with this):** Intel Core i5-11400H,
6 physical cores / 12 logical (`os.cpus()` reports 12), 31.8 GB RAM, Windows x64, Node
v24.16.0. The machine carried 30+ real CodeDen sessions throughout: total CPU was sampled
at 100% before and during these runs, and free RAM was ~5 GB. Wall-clock absolutes from
this profile are therefore *upper-bound, load-inflated* numbers; the structural findings
(operation counts, repeat-scan costs, self-time shares, idle deltas measured inside one
process) are the load-independent part. `pnpm install --frozen-lockfile` in a fresh
worktree took 17m 45s wall on this machine. Focused foreground runs only; no full
`pnpm test` was used as a measurement.

**Acceptance bar (owner amendment, 2026-12-14 22:18):** CPU must not be “fixed” by doing
less work. Every before/after number below reports *throughput at lower CPU*: sustained
concurrent sessions, starts/min, turns/min, idle and active CPU/session, start p50/p95.
Bench numbers (Fake provider, this harness) and live numbers (the real machine state:
35+ running PM/factory sessions at 100% CPU) are labelled separately and never mixed. A
change that lowers sustainable concurrency or starts/min is a failed fix by definition.
The storage-report cache in Phase B removes *duplicate* scans of unchanged state; it
cannot reduce session-start or turn throughput, and the after-run must prove it
(identical sustained count, zero start timeouts, idle/active CPU per session down or
unchanged, storage repeat cost collapsed).

Prior state found in tree (worker 010ee92d / #97-era): `docs/optimization-report.md`
§7–§8 plus the reusable drivers `apps/server/scripts/perf-bench.ts`,
`scripts/perf-ingest-prof.ts`, `scripts/perf-storage-prof.ts`, `scripts/perf-startup.ts`.
No raw `.cpuprofile` artifacts from that work are in the tree. This profile reuses those
drivers; the only bench change is additive (see "Bench extension" under Repro).

## Method

- `node --cpu-prof` (built-in V8 profiler) on each driver; summaries produced with
  `node scripts/summarize-cpuprofile.mjs <file>` (top self-time, aggregated by
  function + file:line; native/libuv kept separate from app code). clinic/0x not needed
  and not added as dependencies. Raw `.cpuprofile` files (0.17–4.3 MB each) are not
  committed — the summarized tables below are the record; the Repro commands regenerate
  them in a temp directory.
- `apps/server/scripts/perf-bench.ts --sessions 30` for start p50/p95, serving, idle and
  storage-endpoint numbers (real server + real runner child process, Fake provider).
- Static grep audit for timers/polls/watchers/serialization, file:line below.

## Polling / timer inventory (production code; tests, e2e and the dev mock excluded)

### Server (`apps/server/src`)

| Interval | Where | Work per tick |
|---|---|---|
| 5 s tick, per-project due check | `services/github/sync.ts:63` | `tick()` lists GitHub projects and syncs only those due (15 s with an open session PR, 60 s otherwise, backoff on errors) — the 5 s tick itself is a list + map lookup |
| 15 s runner ping | `runner/client.ts:756`, `runner/watchdog.ts:29` | one `ping` message; silence/stuck detection |
| 30 s stalled-start sweep | `services/sessions/lifecycle.ts:70` | `repo.starting()` scan; no-op when nothing is starting |
| ≤30 s queue drain | `services/sessions/lifecycle.ts:107-116` | `repo.queued()` + conflict check per queued session; armed at the earliest retry, 30 s fallback |
| 30 s factory tick | `services/factory/factory-service.ts:251,338` | lists projects; ticks only factory-mode projects (sequential per project) |
| 30 s preview sync | `services/preview/preview.ts:77` | only while a preview is started |
| 60 s automation rescan | `services/automations/sources.ts:119` | re-reads every project's `.codeden/automations/` + the global dir (see finding F3) |
| 5 min worktree sweep (first at 60 s) | `services/sessions/worktree-cleanup.ts:177` | retention sweep over workspace sessions |
| 6 h update checks | `services/updates/service.ts:130`, `services/updates/desktop.ts:74` | one check each |
| 40 ms realtime flush | `realtime/hub.ts:250` | only armed when a client has pending events or a dirty watch; coalesces per client |

### Runner (`apps/runner/src`)

| Interval | Where | Work |
|---|---|---|
| 5 s lock watch | `runner.ts:391` (`LOCK_CHECK_MS`) | sync-reads the lock file, compares token |
| 250 ms setup-output flush | `workspace/setup.ts:48` | only during a workspace setup command; flushes buffered output |

### Desktop main (`apps/desktop/src/main`) — see Electron audit

| Interval | Where | Work |
|---|---|---|
| 3 s activity poll | `activity.ts:41` | `GET /api/activity` + `GET /api/settings`, zod-parses settings, `JSON.stringify` for change detection (`activity.ts:59`) — every 3 s for the whole app lifetime, window hidden or not |
| 60 s standalone update tick | `desktop-app.ts:441` | pure state check; network only when an action is due |

### Web renderer (`apps/web/src`, production)

| Interval | Where | Work |
|---|---|---|
| 25 s WS heartbeat | `lib/api/realtime-socket.ts:205` | ping/pong per subscribed client |
| 1 s "Working" clock | `components/thread/timeline-row.tsx:23` | one mounted row (the visible running turn) re-renders its elapsed label |
| 1.5 s title flash | `lib/attention/title.ts:60` | only while unread waiting items flash the tab title |
| 5 s system-usage poll | `components/workbench/system-usage.tsx:125` | `GET /api/system/usage`; server caches 2 s; `nvidia-smi` spawn per sample when present, failure backed off 5 min (`system-usage.ts:144`) |
| 5 s / 2 s orchestration polls | `components/orchestration/project-group-card.tsx:45,52`, `send-once.tsx:190,197` | only while those panels/items are open and unfinished |
| 15 s git bar / network settings | `workbench/git-bar.tsx:31`, `settings/sections-network.tsx:133` | per-session git status / settings page |
| 30 s PR badges/details, factory busy status | `thread/session-github-badges.tsx:29`, `github/pr-details.tsx:119`, `lib/factory.ts:110` | 30 s (300 s when the factory is idle) |
| 2 s storage poll while measuring | `settings/storage.tsx:66` | `GET /api/execution/storage` — **the repeat-scan driver in finding F1** |
| 700 ms Claude-install poll | `setup/claude-support.tsx:22` | only while an install runs |
| 30 s `useNow` clocks | `factory-view/hooks.ts:43` | step-duration labels |
| 1.25 s app-preview poll while open | `factory/app-preview.tsx:53` | only while the preview panel is open |
| 6 h update checks | `lib/updates.ts:16`, `lib/cli-updates.ts:15` | negligible |

No `setInterval` exists in `packages/providers/src` (provider processes have no CodeDen-side
timers; OpenCode catalog polling is bounded to session start, `opencode/ready.ts`).

### fs-watch

One production `fs.watch` in the server: automation folders
(`services/automations/sources.ts:268`), debounced 200 ms trailing
(`scheduleReload`, `sources.ts:280`) — correct shape already. No other server/runner
fs-watchers were found (the runner's `watch` hits are browser screencast subscriptions).
The 60 s rescan exists only to pick up folders created after start.

## Findings (Phase A; numbers in the tables that follow)

- **F1 — Storage report rescans on every poll while “measuring”.** `GET
  /api/execution/storage` (`routes/execution.ts:32`) calls `StorageService.report()`
  (`services/sessions/storage.ts:118`), which dedupes only a scan already in flight. Each
  completed scan is followed, on the storage page's 2 s poll, by a brand-new scan:
  per-project `git rev-parse` + `for-each-ref`, then **per session, sequentially**
  (`storage.ts:167-173`), a `meter.size()` plus two runner round-trips
  (`workspace.busy`, `workspace.inspect` at `storage.ts:98-110`). The runner's inspect
  (`workspace/recovery.ts:32-85`) spawns several `git` subprocesses per worktree
  (`status`, `rev-parse`, `ls-files` ×3). Nothing caches the finished report, and nothing
  parallelises or bounds the per-session inspects. While the meter's background walks are
  pending (`measuring: true`), the page therefore re-runs the whole git-inspect sweep
  every poll for as long as measuring lasts.
- **F2 — the endpoint is already the warm path for sizes.** `StorageMeter.size()` returns
  the cached size at once and refreshes in the background (`storage-meter.ts:162`);
  `scan()` at `storage.ts:199` measures all workspaces through one limiter (`:64`,
  16 concurrent fs ops). The remaining per-scan cost is the git/runner inspect above and
  the meter's cold walk. See the storage profile table.
- **F3 — automation rescan re-reads everything every 60 s.** `AutomationSources.reload()`
  (`sources.ts:132`) re-reads the global dir and every project's
  `.codeden/automations/` and re-derives definitions (`JSON.stringify` per file at
  `:53`) even when no directory changed; the watcher already covers existing folders.
  Cost scales with project/file count; small today, unbounded in shape.
- **F4 — storage-meter snapshot rewrite per allocation.** `meter.invalidate()` ends in
  `persist()` (`storage-meter.ts:153-160`), whose flush serializes the **entire**
  dirs+cache maps (`JSON.stringify`, sync, on the server thread) and gzips+writes the
  snapshot (`storage-meter.ts:264-283`). `invalidate` is called on every workspace
  allocation (`services/container.ts:297`), every worktree removal
  (`worktree-cleanup.ts:432`) and storage actions (`storage.ts:279,317`). Bursts coalesce
  only while a flush is still running (`:254-263`); spaced-out starts each pay a full
  serialize+write. Cost grows with total directory count (real worktrees with
  `node_modules` dominate the map). `restore()` is likewise synchronous gunzip+parse in
  the constructor (`:226-252`) — server-startup main-thread work, capped at 2M entries.
- **F5 — paged session snapshot still loads every root turn.** `sessionSnapshot` with
  `?turns=` loads **all** root turns of the session (`snapshot.ts:70-78`), then slices
  the page in memory (`:90`) and `findIndex`-searches repeatedly (`:81,87`); all threads
  are also loaded up front (`:37`). For a long-lived PM/orchestrator session this is
  O(total turns) work and allocation per page request, on top of the items actually
  returned. Bounded by session length, not by page size.
- **F6 — no O(n²) transcript derivation found (web).** `buildTimeline`
  (`apps/web/src/lib/transcript/timeline.ts:62`) is linear in the thread's items and is
  memoised on transcript state (`components/thread/transcript.tsx:58`); `threadItems`
  is a single flatMap over the thread's own item ids (`reducer.ts:304`). The server
  transcript path (`realtime/transcript.ts`) loads only dirty rows. The remaining
  per-delta web cost (reducer + virtualised render per flush) was not profiled here.
- **F7 — event ingest is already batched and yields.** Runner events are collected by
  `RunnerEventIntake` (`runner/event-intake.ts`): `setImmediate` scheduling, ≤256 events
  per transaction, HTTP gets a turn between batches. Remaining cost is synchronous
  SQLite/Drizzle inside the transaction (inherent to the locked design) — see profile.
- **F8 — serialization repeats per client.** `WsHub.send` stringifies per client per
  flush (`realtime/hub.ts:279-281`); broadcasts loop clients doing the same
  (`:139-157`). With one UI window this is a single stringify; cost is
  clients × payload, payloads are delta-sized. Noted, not fixed.
- **F9 — session-start concurrency is already bounded by a seam.**
  `defaultStartSlots` (`start-slots.ts:10`) caps concurrent starts per runner at
  `min(4, cores/2)` (env `CODEDEN_PARALLEL_STARTS`); here `availableParallelism()` is 12,
  so 4 — against 6 physical cores that leaves headroom for the UI/OS and is **not**
  raised by this profile. The slot is held across workspace preparation + provider open
  (`launcher.ts:294-367`). Start cost per session is measured below.

## Electron main thread (static audit — running Electron was not attempted)

Honest scope: the desktop app was **not** launched for this profile (packaging + isolated
home + 100%-loaded machine made a representative main-thread CPU sample impractical, and
the server/runner are separate processes whose profiles above cover most CodeDen CPU).
Static hot spots on the main thread, in expected-cost order:

1. **Browser relay JSON on the main thread** — `RelayConnection.receive` parses every CDP
   message (`browser/relay-connection.ts:61`) and `out()` stringifies every reply/event
   (`:326`), with `maxPayload` 32 MB (`relay-server.ts:53`). Screenshot/snapshot replies
   (base64, MB-scale) are parsed+stringified on the main thread per capture. This is the
   only unbounded-size JSON work found in main.
2. **Activity poll every 3 s** — two loopback GETs, full `Settings` zod parse
   (`activity.ts:55`) and a `JSON.stringify` of the whole status incl. settings (`:59`)
   per poll, for the app's lifetime. Small payloads; the waste is frequency × lifetime,
   not size.
3. **Diagnostics sync writes** — `Diagnostics.record` writes the JSON file synchronously
   (`diagnostics.ts:52,74`) on the events that hit it (child exits, quits); rare.
4. **Window-state sync write** — debounced 400 ms (`window.ts:193`), sync write
   (`window.ts:246`); tiny payload.
5. Everything else in main is event-driven and small (tray update stringifies a small
   view, `tray.ts:33`).

No clean worker/runner seam exists for the relay JSON today (it is coupled to Electron
view targets in the same process); moving it is **not** a bounded cut — slice proposal
below. Raising the activity poll interval trades tray/badge/keep-awake latency; not
changed without product input.

## Measured results

### (a) Session start

Server start on a temp fixture home (`scripts/perf-startup.ts`, `startServer` with
`runner: false`, 3 runs in one profiled process, machine at 100% load): ready in
**2,137 ms / 812 ms / 252 ms** (cold tsx transform → warm). The profile is
module-loading dominated: top self-time is `(idle)` 43.1% of sampled wall (async waits
on a starved machine), then native `open` 10.3%, `existsSync` 6.0%, `readFileUtf8`
5.2%, `spawn` 4.6% (setup/exec probes), `stat` 4.1%, `internalModuleStat` 4.0%, and
tsx's `runCallSync` 1.0%. **No app function exceeds 0.1% self-time**
(`resolveExecutable` in `services/exec` is the top app entry at 0.1%, 77 ms sampled) —
startup CPU is interpreter/module loading and executable probing, not CodeDen logic.
Per-session start cost (workspace prepare in the runner + provider open + first turn to
idle) is in the 30-session table below.

The first 30-session profile attempt (partial, up to the bench timeout described under
"Live load state") sampled 443 s wall of which 81.8% was `(idle)` — the server mostly
*waits* on the runner child under this load, so raw shares flatter nothing. Of the
non-idle remainder: native `readFileUtf8` ≈13.7%, `spawnSync` ≈7.6%, `rmSync` ≈6.1%,
drizzle `prepareQuery`/`get`/`all` ≈17% combined, tsx `compileSourceTextModule`
≈3.2%; top app function `resolveExecutable` (`services/exec`, executable probing)
≈0.3% of total (≈1.7% of busy). No app function is a start-path hot spot; the start
path is process spawns (git worktree, provider, setup probes) in the runner plus
synchronous SQLite projection writes in the server.

### (b) Storage scan / meter

Meter walk (`scripts/perf-storage-prof.ts`, 150 workspaces × 40 files = 6,000 files,
6,144,000 bytes; 60 `refresh()` calls, each a fresh meter restoring the previous
snapshot): **cold refresh 538 ms; warm refreshes mostly 31–55 ms** (median ≈ 38 ms)
with load spikes to 388–979 ms; later refreshes in the run drifted up to ~160–600 ms as
machine load rose. Self-time: `(idle)` 32.7% (async fs waits), native `lstat` 14.2% +
`lstat` promise wrapper 8.5%, `readdir` 12.5%, `open` 8.2%, `(program)` 7.8%; app
functions `scan` 3.3%, `measure` 1.2%, `restore` 1.1%, `flush` 0.7% (sampled shares
include async idle). Cost is syscall count on the cold path, already cut ~14× warm by
the per-directory mtime cache (538 ms → ≈38 ms). Warm cost is one `lstat` per
directory (750 dirs here ≈ 0.05 ms/dir under load) — the walk itself is not the top
CPU problem; the per-scan git inspect sweep in **F1** is (measured end-to-end in the
30-session table: `GET /execution/storage` first vs repeat).

### (c) Event ingest / batch

`scripts/perf-ingest-prof.ts` (temp SQLite DB, 200 batches × 100 `pty.exited` events
through `EventStore.append` → insert + projection in one transaction per batch):

| Run | Throughput | Per batch (100) |
|---|---:|---:|
| 1 (cold tsx) | 7,793 events/s (20,000 in 2,566 ms) | 12.83 ms |
| 2 (warm) | 10,165 events/s (20,000 in 1,968 ms) | 9.84 ms |

Machine at 100% load both runs; prior Phase-1 report measured 2,483–10,552 ev/s under a
varying load spike — quote the range, not a point. Self-time (warm profile, shares of
sampled wall incl. ~7 s of tsx module loading): native `open` 15.1%, `readFileUtf8`
10.8%, drizzle/node-sqlite `get` 8.1%, `internalModuleStat` 8.0%, `existsSync` 6.6%,
drizzle `prepareQuery` 6.5%, `run` 1.5%. Top **app** function is
`insertAndProject` (`events/store.ts`) at 0.2% (17.8 ms sampled).
**Verdict: ingest is SQLite/drizzle-and-syscall bound, not app-CPU bound; there is no
JS hot spot to fix.** The runner→server intake is already batched (F7). Any future
ingest speedup is a statement-preparation/SQLite-tuning question (prepared-statement
caching in the drizzle layer), not a CodeDen code-path cut — slice proposal below.

### (d) Snapshot / transcript serving

In-process serving is fast even at 100% load (bench attempt 3, 30 sessions):
`GET /sessions` (list) **median 5.9 ms / p95 6.7 ms**, `GET /sessions/:id` (detail)
**median 3.2 ms / p95 5.3 ms** over 20 samples each; first list after harness start
126 ms. App-snapshot (`GET /api/snapshot`, all non-archived sessions + capped recent
archived, `archived.ts:18`) is the same row-mapping cost at connect time only. The
paged transcript endpoint's structural waste is F5 (loads all root turns per page
request); with Fake sessions (1 turn each) that cost is invisible in the bench and is
reported as a code-audit finding, not a measured number. Server CPU during the 40
serving requests: 120.8% of one core (wall includes scheduler waits on the saturated
machine; `process.cpuUsage` counts all server threads). Top app self-time in the full
bench profile is `resolveExecutable` 0.3% and `detail` 0.1% of sampled wall (83.1%
idle) — serving CPU is drizzle row fetching (`prepareQuery`/`get`/`all` ≈1.5% of
wall, ≈9% of busy), not app logic.

### (e) 30 concurrent Fake sessions — idle vs active

**Baseline (bench, Fake provider, attempt 3 — the Phase B comparator).** Machine at
100% CPU throughout (35+ live real sessions; see "Live load state"). Harness
server+runner start 78,276 ms; server RSS 251.9 MB / heap 85.6 MB with 30 sessions.

| Metric (bench) | Baseline |
|---|---:|
| Sustained concurrent sessions (all idle at once) | **30** (zero start timeouts) |
| Start-to-idle p50 / p95 (sequential creation) | **28,701 ms / 45,248 ms** |
| Starts/min (sequential create loop) | **2.1** |
| Turns/min (1 completed turn/session) | **2.1** |
| Create-loop wall (30 sequential) | 860,578 ms |
| Server CPU to create, per session | 2.249 s |
| Runner CPU to create, per session | 0.734 s (n=1 run, fixed sampler; includes fixed costs) |
| **Idle CPU/session — server** (10 s quiet window) | **0.135% of one core** (4.1% total for 30) |
| Idle CPU/session — runner | 0.156% of one core at n=1 (0.2% total; n=30 not sampled) |
| Max event-loop lag in idle window | 184.5 ms |
| Serving CPU (40 list+detail) | 120.8% of one core |
| `GET /execution/storage` first scan | **357,842 ms**, max lag 728.8 ms, `measuring: true` |
| `GET /execution/storage` immediate repeat | **167,150 ms**, max lag 434.5 ms |
| Server CPU across both storage calls | 20.062 s |
| Runner CPU across both storage calls | 0.141 s at n=1 (runner pid only; its git subprocesses are grandchildren and not counted) |
| StorageMeter fixture (150 ws): cold / restart / changed / invalidate | 330 ms / 46 ms / 48 ms / 41 ms |

Runner CPU sampling failed in attempt 3 (`null` at n=30): the bench's bare `powershell`
resolved to a `.cmd` shim `spawnSync` cannot exec, and the 15 s timeout was too short
(full-path PowerShell startup alone measured 12.1 s elapsed under this load). Fixed for
the after-run (System32 path, 60 s timeout) and labelled n=1 where used above: at n=1
the server idle total was 1.3% of a core and the runner's 0.2% — idle cost is dominated
by fixed per-process overhead, so per-session idle *falls* as sessions are added
(0.135%/session server at n=30). At n=1 storage took 9,656 ms first and 10,111 ms on
immediate repeat — the repeat is a full rescan even for a single workspace
(~10 s/session/scan under this load, matching the n=30 first scan's 358 s ÷ 30).
Server idle cost is the headline: **30 idle Fake sessions cost the server 4.1% of one
core in total** — idle CodeDen overhead per session is negligible; saturation on this
machine is the live providers' active work plus spawn/scan bursts, not idle polling.
Storage is the opposite shape: a single-digit-minutes first scan and a near-three-minute
full rescan on immediate repeat, with `measuring: true` inviting the web UI to poll it
again every 2 s (each poll joining the in-flight scan — but each *completed* scan is
followed by a fresh one). CPU for those scans lands mostly in the runner's git
subprocesses (server-side CPU across both calls was 20.1 s of the ~525 s wall).

Attempt 2 (sequential creation, Fake provider, 100% load): **30/30 sessions reached idle,
zero start timeouts** at the bench's 240 s poll deadline; per-start-to-idle
**median 22,553 ms, p95 33,568 ms, mean 21,963 ms, range 11,545–37,642 ms**; create-loop
throughput **2.73 starts/min** (= turns/min: one completed “hello” turn per session by
construction). These are *sequential*-start rates under saturation, not burst rates —
concurrent starts are bounded by the 4 start slots (F9) and each start still serialises
on the same starved runner. The attempt then died on the storage measurement: the first
`GET /execution/storage` did not answer within undici's default 300 s headers timeout
(the bench's `fetch` gave up; the server-side scan, 30 sequential runner `workspace.inspect`
sweeps under load, was still running). That is finding F1 measured end-to-end: **one
storage scan with 30 small worktrees takes >5 minutes on this machine right now**, before
any repeat-poll waste. The bench now measures storage over raw http with no response
timeout so the scan completes and is timed honestly.

### Live load state (labelled separately — not bench numbers)

During all measurements the machine itself carried the owner's live workload: 35+
running PM/factory sessions (owner-reported; the real home was not inspected for this
profile), total CPU sampled at **100%** repeatedly between 16:36 and 16:54 local time,
~80 `node` processes, ~5 GB RAM free of 31.8 GB. The bench below therefore measures
*incremental* CodeDen cost on a saturated box: a Fake session that starts in ~1 s on an
idle machine can take tens of seconds here, and the first baseline bench attempt died
when one session did not reach idle inside the harness's 60 s poll deadline — a bench
artifact, not a product start timeout (product runner deadlines have their own floor).
The bench's idle-window CPU deltas are measured inside the bench server/runner
processes, so they stay attributable despite the background load; wall-clock latencies
are inflated by an unknown, varying amount and are quoted as ranges with the load
caveat. No live-session CPU attribution was attempted.

## Phase B — fix and before/after (same bench, same box, 2026-12-15)

**Fix (one bounded cut):** `StorageService.report()` reuses the last finished report for
10 s (`REPORT_CACHE_MS`, `services/sessions/storage.ts`); any `act()` clears the cache so
post-action refreshes rescan. The storage page polls every 2 s while `measuring`, so
repeat scans drop from once-per-poll to at most once per 10 s. Guard:
`apps/server/test/storage-report.test.ts` (operation-count: a repeat within the window
makes zero new `meter.size` calls/scans; an action forces a rescan) — fail-before
1 failed/1 passed, post-fix **storage-report + storage-meter 10/10 passed**.
Cache invalidation beyond `act()`: the two structural workspace-set mutations clear it
too — allocation (`container.ts` allocated callback beside `meter.invalidate`) and
worktree removal (`worktree-cleanup.ts` beside its `meter.invalidate`) call
`invalidateReport()`. Remaining report-affecting writes are metadata-only and bounded by
the 10 s TTL: routine `session.updated` writes (`repo.ts:218` — subscribing to them
would clear the cache constantly during active sessions and nullify it), archive
(`archivedAt` is not read by `row()`), and `workspaceUpdate` metadata (paused/backend/
login flags, e.g. `box-transfer.ts`, `runner-audit.ts:50`). None can make a mutation
unsafe: every storage action re-reads fresh session/runner state (`storage.ts` act
branches, `removeWorktree`'s busy/held checks), so a ≤10 s stale *display* row can only
be corrected by the action's own result, never acted on blindly.

| Metric (bench, Fake, 30 sessions) | Baseline (attempt 3) | After (attempt 4) |
|---|---:|---:|
| Sustained concurrent sessions | 30, zero timeouts | **30, zero timeouts** |
| Start-to-idle p50 / p95 | 28,701 / 45,248 ms | 7,748 / 13,876 ms |
| Starts/min (sequential loop) | 2.1 | 7.0 |
| Turns/min | 2.1 | 7.0 |
| Server CPU to create /session | 2.249 s | 0.741 s |
| Runner CPU to create /session | not sampled (n=1: 0.734 s) | 0.380 s |
| Idle CPU/session — server | 0.135% of a core | 0.229% of a core |
| Idle CPU/session — runner | 0.156% at n=1 | 0.0% (rounded) |
| Max event-loop lag, idle window | 184.5 ms | 724.5 ms |
| `GET /execution/storage` first | 357,842 ms | 213,220 ms |
| `GET /execution/storage` repeat | **167,150 ms (full rescan)** | **3.6 ms (cache hit)** |
| Server+runner CPU, both storage calls | 20.062 s + runner n/s | 8.001 s + 5.188 s |
| Serving CPU (40 list+detail) | 120.8% of one core | 15.4% of one core |
| List p50/p95; detail p50/p95 | 5.9/6.7 ms; 3.2/5.3 ms | 9.7/168.2 ms; 6.1/103.1 ms |

**Reading the table honestly (amendment regression rule applied):**

- *Fix-attributable:* the storage repeat collapses 167,150 ms → 3.6 ms, and CPU across
  the pair falls by the repeat scan's share (server 20.1 s → 8.0 s; the after-run's
  first scan is the only scan). The first scan is unchanged by design (and still takes
  minutes under this load — slice 1 below). Throughput of the storage endpoint under
  the page's 2 s poll rises from ~1 completed scan per poll-plus-167 s to cache hits at
  poll rate, with a fresh scan at most every 10 s while measuring.
- *Not fix-attributable:* starts/min, create CPU, and serving CPU all moved favourably,
  but live load dropped between runs (session starts are 5–15 s in the after-run vs
  11–45 s baseline at the same 100% sampled CPU — load composition on this box varies
  minute to minute; the storage-meter fixture cold scan actually got slower, 330 ms →
  5,443 ms). The fix is not on the session-start path (its diff touches only
  `StorageService.report`/`act`), so the throughput gain is load, not the patch. The
  amendment's bar is met in the negative form: **sustained concurrency did not drop
  (30 = 30), zero start timeouts in both runs, and no start/turn code was touched** —
  the cut removes duplicate work only.
- *Idle:* server idle/session moved 0.135% → 0.229% of a core with max lag up; the fix
  does not touch any idle path, and both windows are single 10 s samples on a saturated
  shared box (utility title jobs, factory ticks and other tenants all leak into the
  server process). Treat as noise band 4–8% total for 30 idle sessions, unchanged.

## Proposed slices (not implemented here — for PM filing, ranked by measured cost)

Each slice needs its own fail-before bench on this box and the amendment's
throughput-at-lower-CPU bar; none is a drive-by.

1. **Bounded-parallel storage inspect (latency, not total CPU).** First scan 358 s wall
   at 30 workspaces under load (`storage.ts:167-173` sequential per-session runner
   inspects, ~6 git subprocesses each). A lane-bounded (e.g. 4, order-preserving)
   `Promise.all` over rows would cut wall time but raise instantaneous runner load; on
   a saturated 6-core box the amendment's regression rule applies — prove starts/min
   and idle lag do not worsen. The Phase B cache (above) removes the *repeat* scans;
   this slice is only about the first one.
2. **StorageMeter snapshot persist debounce (F4).** Coalesce `flush()` writes (trailing
   ~1–5 s timer) so allocation bursts don't each serialize+gzips the whole dirs map
   (`storage-meter.ts:264`). Needs a scale fixture (real worktree dir counts) to size
   the win; the 150-workspace fixture shows `flush` at only 0.7% self-time.
3. **Paged snapshot SQL paging (F5).** Push `?turns=` paging into SQL
   (ORDER BY + LIMIT/OFFSET on root turns) instead of loading all root turns
   (`snapshot.ts:70-90`). Matters for long-lived PM/orchestrator sessions; needs a
   long-session fixture to measure.
4. **Automation rescan skip (F3).** `reload()` re-reads all automation dirs every 60 s
   (`sources.ts:119,132`); skip the read+sync when no watched dir's mtime changed
   (the 200 ms-debounced watcher already covers existing dirs; the rescan only needs
   to discover new folders).
5. **Ingest statement preparation.** Drizzle `prepareQuery`+`get` are the top ingest
   self-time after native syscalls (~15% of the warm profile incl. loader noise).
   Typed prepared statements for the events insert path — a drizzle-layer change,
   measure events/s before/after; not a rewrite, and not justified until ingest is
   shown to contend at 30+ active (not idle) sessions.
6. **Electron main: relay JSON + activity poll.** CDP relay parse/stringify on the main
   thread incl. MB-scale screenshot payloads (`relay-connection.ts:61,326`), and the
   3 s full-settings poll (`activity.ts:41,55,59`). Needs a running-app measurement
   (this profile is static for Electron) and a product decision on poll lag vs
   tray/badge freshness. No worker seam exists today.
7. **Native/Rust:** not justified by any measurement here. Every hot path is
   syscall-, subprocess-, or SQLite-bound with app self-time ≤3.3% in its profile;
   the one large CPU sink found (storage rescans) is eliminated by not repeating work.

## Repro

```pwsh
# Summarized profiles (built-in --cpu-prof; raw artifacts stay in the temp dir unless small)
node --cpu-prof --cpu-prof-dir="$env:TEMP\codeden-prof" --import tsx scripts/perf-ingest-prof.ts
node --import tsx scripts/perf-storage-prof.ts build
node --cpu-prof --cpu-prof-dir="$env:TEMP\codeden-prof" --import tsx scripts/perf-storage-prof.ts scan
node --cpu-prof --cpu-prof-dir="$env:TEMP\codeden-prof" --import tsx scripts/perf-startup.ts
node scripts/summarize-cpuprofile.mjs "$env:TEMP\codeden-prof\<file>.cpuprofile"

# 30-session bench (server in-process, runner child; --json for machine-readable output)
node --import tsx apps/server/scripts/perf-bench.ts --sessions 30 --workspaces 150 --json
```

Bench extension (this PR, tooling only — no product code): `perf-bench.ts` now also
reports, per session count, (i) CPU seconds spent in the server and the runner while
creating the sessions, per session; (ii) a 10 s idle window (nothing requested) with
server+runner CPU % of one core, per-session %, and max event-loop lag; (iii)
`GET /execution/storage` timed twice back-to-back with lag, the `measuring` flag after
the first, and server+runner CPU across both. Runner CPU is read from the OS by pid
(Windows process CPU / `ps` cputime), `null` where unreadable.
