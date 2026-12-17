# #114 start-under-load bench (follow-up to PR #127)

Concurrent-start load evidence for issue #114, replacing PR #127's sequential
`perf-bench --sessions 30` artifact (concurrency 1, Fake-only, no failure counter —
invalid as a load gate, per the post-merge audit by `d1b04f36` on PR #127).

Harness: `apps/server/scripts/perf-start-load.ts` (new, self-contained).
Raw JSON: `114-start-load.before.json`, `114-start-load.after.json` (same directory).

Overlap note: PR #142 (#97) rewrites `apps/server/scripts/perf-bench.ts` for 100–300
session scaling and is still open; a separate CPU-profiler session was also in flight.
This script deliberately does not modify `perf-bench.ts`; on rebase/merge, dedupe by
keeping one concurrent-start arm (this one's Fake + serve-ready arms map onto #142's).

## Method

Three arms, each launching all starts concurrently (no sequential POST→idle loop):

- **fake-concurrent**: real server + runner (Fake provider) via `startHarness`;
  36 × `POST /sessions` in flight at once (30 + 6 overflow), timed POST→idle with one
  shared poll loop. Admission pinned at `CODEDEN_PARALLEL_STARTS=3` (the 6-core default
  `min(4, cores/2)`), so the single per-runner limiter binds as it would on the target.
  Per start it records **queue wait** (launch until the "waiting for a start slot" step
  ends) and **end-to-end** (launch→idle, which includes that wait); the 31st+ starts are
  reported as their own tail. That is the user-visible "stuck on Starting" time.
- **serve-ready-concurrent**: 30 concurrent `OpenCodeServer.start` against the
  delayed-ready fake `opencode serve` stub (the `opencode-slow-start` fixture),
  URL line delayed 2.5 s — exercises the serve-ready wait the Fake arm never touches.
- **serve-ready-slow**: same with a 21 s URL delay — past the old fixed 20 s first wall.

Failure = start never reaches idle / `session.start` errors; timeout failures counted
separately (deadline exceeded or timeout-classified error). p50/p95 are over successful
starts; `maxConcurrent` is the peak in flight observed by the bench.

## Results

Before: base `fdf7af0` (PR #127 head was `2e4b57a`; `fdf7af0` is current main).
After: `f77acf2` (this change). Version 0.13.2 both runs.
Host for both: Windows 11, Intel Core i5-11400H (6 physical cores, 12 logical
processors - Node reports 12), 32 GB, Node v24.16.0 - **not** the 6-core target;
see caveats. Box CPU was ~100% in every arm of both runs (other sessions live on this
box), so this is a saturated-box sample, not an idle-machine one.

| Arm | Run | Failures (timeout) | Start p50 | Start p95 | Starts/min | Max concurrent | Wall |
| --- | --- | --- | --- | --- | --- | --- | --- |
| fake-concurrent (30) | before | 0 (0) | 73.0 s | 140.3 s | 8.2 | 30 | 220 s |
| fake-concurrent (30) | after | 0 (0) | 31.9 s | 58.9 s | 19.4 | 30 | 93 s |
| serve-ready (30, 2.5 s delay) | before | 0 (0) | 4.33 s | 4.86 s | 326 | 30 | 12 s |
| serve-ready (30, 2.5 s delay) | after | 0 (0) | 3.53 s | 3.64 s | 440 | 30 | 4.1 s |
| serve-ready-slow (30, 21 s delay) | before | 0 (0) | 23.2 s | 23.6 s | 72 | 30 | 25 s |
| serve-ready-slow (30, 21 s delay) | after | 0 (0) | 22.1 s | 22.3 s | 79 | 30 | 23 s |

Reading the numbers honestly:

- **Gate result: zero start-timeout failures at 30 concurrent starts, every arm, both
  runs.** (The before run passing too is expected: the old code already had the 60 s
  retry; what was invalid in PR #127 was measuring it sequentially.)
- Success-path latency is governed by the work (Fake turn, stub delay, spawn cost),
  not by the budget — budgets only decide when a slow start fails. The fake arm's
  before/after delta is therefore **not** claimed as a code speedup: both runs were on
  a 100%-CPU shared box (35+ live sessions box-wide), one sample each. Directionally
  there is no regression in wall time or starts/min.
- The slow arm (21 s > old 20 s first wall) passes on both; after this change the
  windows are adaptive (measured p95, in-flight starts, cores — see
  `adaptiveServeStartWindowsMs`), so a start slower than every recent start still gets
  a growing second window instead of the old fixed 20 s + 60 s.
- CPU per start cannot be attributed from these runs: box CPU sampled from
  `os.cpus()` was ~100% throughout (the box's other sessions dominate), and provider
  child CPU is not attributed per start. No lower-CPU claim is made.

### Recovery rerun (this branch, rebased onto main)

The branch was recovered after its predecessor session stopped, then re-run on the same
laptop: Intel Core i5-11400H, **6 physical cores / 12 logical processors** (Node's
`availableParallelism()` reports 12), 32 GB, Windows 11, Node v24.16.0. The box was at
~100% CPU with many other agent sessions running, so these are saturated-box samples.
Raw JSON: `114-start-load.recovery.json` (all arms) and
`114-start-load.recovery-fake.json` (a second Fake-arm sample).

| Arm | Run | Failures (timeout) | Start p50 | Start p95 | Starts/min | Max concurrent | Wall |
| --- | --- | --- | --- | --- | --- | --- | --- |
| fake-concurrent (30) | recovery A | 1 (0) | 190.0 s | 267.7 s | 4.2 | 30 | 429.5 s |
| fake-concurrent (30) | recovery B | 0 (0) | 156.3 s | 251.3 s | 4.0 | 30 | 452.0 s |
| serve-ready (30, 2.5 s delay) | recovery A | 0 (0) | 6.3 s | 7.1 s | 221.7 | 30 | 8.1 s |
| serve-ready-slow (30, 21 s delay) | recovery A | 0 (0) | 23.7 s | 24.6 s | 72.3 | 30 | 24.9 s |

- **Timeout failures: 0 in every arm of every run**, which is the gate claim.
- Recovery A's single Fake-arm failure was a session that ended `failed` with no start
  error (not a start timeout); it did not reproduce in run B: 1 of 60 Fake starts across
  the two runs, on a box several times slower than the already-saturated original run.
  These p50/p95 are load artifacts, not target numbers.

### Queued-start latency (36 launched, admission 3)

The audit's load gate only ever measured admitted boots: with admission 3, at least 33
of 36 starts wait for a slot, and that wait is what a user sees as stuck. Measured
explicitly on the same saturated box (raw JSON `114-start-load.queue.json`):

| Metric | All 36 starts | 31st+ starts (6) |
| --- | --- | --- |
| Queue wait (launch → slot) p50 | 163.7 s | 316.3 s |
| Queue wait p95 | 360.2 s | 372.9 s |
| End-to-end (launch → idle, incl. queue) p50 | 202.4 s | 379.6 s |
| End-to-end p95 | 399.3 s | 406.3 s |

- 0 failures (0 timeout), max 36 in flight, wall 536 s; box CPU 99.9% and 76–78
  box-wide `node.exe` processes during the arm (a proxy for concurrent agent sessions:
  the box is deliberately busy with agent-per-issue work).
- Queue wait dominates end-to-end: ~360 s of the ~399 s p95 is waiting for a slot.
  That is the "Starting" symptom as a capacity limit (admission 3 on a loaded box),
  not a start failure: no start timed out, and the budget timer only starts once the
  slot is taken, so the wait itself never causes a start-timeout.

### Send latency under load (36 concurrent prompts)

After the starts went idle, each session got one prompt at once, in the same run
(raw JSON `114-start-load.send.json`):

| Metric | Value |
| --- | --- |
| `session.send` round trip p50 / p95 / max | 2.99 s / 16.42 s / 17.41 s |
| Delivered / queued / steered | 35 / 0 / 0, plus 1 retryable `409 workspace_busy` |
| Timeout failures | 0 |

- The POST is the server's send path: when it delivers, it awaits the runner's
  `session.send`, so this is the round trip that times out under load. The runner's
  deadline is a fixed 30 s from command receipt (`RunnerClient.request` default), and
  the runner handler awaits the previous turn's checkpoint chain before sending. At
  p95 16.4 s more than half of that deadline is gone on this box, and the owner sees
  send timeouts at 60+ sessions. Deadline-from-dequeue for sends is not part of this
  PR: it is filed as a follow-up (see the PR body).
- The one failure is a retryable `409 workspace_busy` (workspace transition still in
  progress right after the start), not a timeout.

## Caveats

- **Wrong machine, recorded**: this host is a 6-physical-core laptop with 12 logical
  processors (which Node reports as 12) and 32 GB - not the 6-core target. Admission was
  pinned to the 6-core default (3), but per-core speed and total parallelism are the
  host's, so these numbers are an upper bound for the 6-core target. Re-run
  `apps/server/scripts/perf-start-load.ts` on the 6-core box before treating the
  p50/p95 as target numbers. PR #127's artifact had the same defect (12-core host).
- One sample per arm on a saturated shared box; repeat before comparing small deltas.
- **Concurrent load is a proxy**: each arm records box-wide `node.exe` processes
  before/after (76-78 during the queue run) and box CPU. The box is deliberately busy
  with agent-per-issue work, so absolute latencies are upper bounds, not targets.
- Fake provider is in-process and the serve arms use the fake-opencode stub, not a real
  `opencode` binary: real per-start process cost (MCP servers, plugins, model calls)
  is not measured here.
- `starts/min` includes harness start-up in the fake arm's wall time.

## Mechanism this bench gates

- Single limiter: server per-runner `StartSlots` (the runner boot queue is deleted).
- Stacked adaptive budgets with deadline-from-boot-begin: serve-ready (floor 20 s,
  cap 90 s first window + ≤120 s retry) < runner `openSession` (floor 240 s, cap
  480 s, or the server's remaining budget when sent) < server `session.start`
  (floor 300 s, cap 900 s). Queue time waiting for a slot is never charged.
- Opening starts are time-bounded and cancellable (stop/drain/closeAll); timeouts
  emit step/elapsed/budget/attempt. Covered by unit/integration tests, not by this
  bench (see PR body for counts).
