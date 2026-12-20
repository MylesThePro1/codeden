# Free-model limits (measured)

**A snapshot, not a promise.** Provider limits and the free catalog change. These numbers were
measured on **2026-12-19** on one machine and one account, with OpenCode 2.6.4. Re-run the probe
(`apps/server/scripts/free-model-probe.ts`) before relying on them.

The free list itself is not written down here as a policy: CodeDen reads it from the live
provider catalog on every selection (`freeModels` / `freeStatusOf` in
`packages/contracts/src/free-models.ts` and `packages/providers/src/opencode/models.ts`). This
page only records what the catalog said on that day and how the free models behaved under load.

## How it was measured

- **Harness:** `node --import tsx apps/server/scripts/free-model-probe.ts`. It is opt-in and
  bounded; it is not part of `pnpm test`.
- **One turn:** one prompt ("Reply with exactly one word: pong") in a fresh OpenCode session
  with every tool denied, so a turn is one short model answer and nothing else.
- **One level:** N sessions prompted at once, two rounds (2N turns), no retries. The ladder was
  2, 4, 8, 16, 24; one run then repeated 24 and climbed 32 and 48. The probe records successful
  turns, start latency (prompt sent to `session.execution.started`), turn latency (prompt sent
  to the terminal event), error classes with their exact messages, and machine load.
- **The knee rule:** stop climbing when a turn is rate limited, or when p95 turn latency grows
  faster than concurrency (a 25% margin above linear, and at least a 500 ms increase, so one
  noisy tail does not stop the ladder). The provider's backoff is waited out; a hard account
  limit stops everything.
- **Machine:** 12 logical cores (Intel i5-11400H), 32 GB RAM, Windows 11 (x64), Node 24.16.0.
- **Machine load:** CPU was **100% busy at every level**: other CodeDen sessions and 20+
  OpenCode server processes (`serve --service` plus stdio servers, the probe's own included)
  were running. Free RAM during the levels was 1.2-6.3 GB (the lowest sample per level; the
  server count is one process-table sample). The latencies below are therefore upper bounds
  under heavy local load, not a quiet machine's numbers.
- **The runs:** `--models opencode-go/subq-savant-1.4-free --rounds 2`,
  `--models opencode-go/beam-contributor,opencode-go/iceman-contributor-free --rounds 2`, and
  `--models opencode-go/subq-savant-1.4-free --counts 24,32,48 --rounds 2`.

## The live catalog on 2026-12-19

13 free models were listed (price 0, or a `-free` id with no price). OpenCode Go was listed
with three of them.

| Sub-provider | Model | Status | Context |
|---|---|---|---|
| opencode | `deepseek-v4.1-flash-free` | active | 200k |
| opencode | `muse-ember-1.1-free` | active | 1M |
| opencode-go | `subq-savant-1.4-free` | beta | 4M |
| opencode | `subq-savant-1.4-free` | beta | 4M |
| opencode | `flint-v1.1-free` | active | 256k |
| opencode-go | `beam-contributor` | active | 1M |
| opencode | `hy4-flash-free` | active | 1M |
| opencode | `iceman-free` | active | 256k |
| opencode-go | `iceman-contributor-free` | active | 1M |
| opencode | `nemotron-3.5-super-vl-free` | active | 1M |
| opencode | `mimo-v2.6-flash-free` | active | 200k |
| opencode | `nemotron-3.5-lightning-free` | active | 256k |
| opencode | `big-pickle` | active | 200k |

Notes from that day:

- `beam-contributor` has no `-free` marker and is free by its listed price (0/0): the price
  decides, not the name.
- `muse-ember-1.1-free` answered again, so its entry in `KNOWN_DEAD_MODELS` was removed.
  `deepseek-v4.1-flash-fast` and `kimi-k3.1-pro-fast` stay there (not re-measured).
- OpenCode's provider list is **not stable across server starts**: one start listed only
  `openai` and `opencode`, and the next listed `opencode-go` as well. A free model can be
  missing from one catalog read. CodeDen handles that by falling to another free model.

## The measured curve

Two rounds per level, so N=2 is 4 turns, N=8 is 16, N=24 is 48. Start and turn are p50/p95 in
milliseconds.

### opencode-go/subq-savant-1.4-free

| N | turns ok | start p50/p95 | turn p50/p95 | CPU | free RAM | OpenCode servers |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 4/4 | 350/482 | 1191/1902 | 100% | 3539 MB | 20 |
| 4 | 8/8 | 898/992 | 1281/2247 | 100% | 1548 MB | 20 |
| 8 | 16/16 | 1016/1358 | 1745/3113 | 100% | 3757 MB | 20 |
| 16 | 32/32 | 2513/2679 | 3091/4949 | 100% | 1620 MB | 20 |
| 24 | 48/48 | 3716/5818 | 5736/5914 | 100% | 1264 MB | 20 |

No knee through 24: p95 turn latency grew 3.1x while concurrency grew 12x. Throughput
(turns/second from p50) rose from 1.7 at N=2 to 5.2 at N=16, then fell to 4.2 at N=24.

### opencode-go/beam-contributor

| N | turns ok | start p50/p95 | turn p50/p95 | CPU | free RAM | OpenCode servers |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 4/4 | 373/418 | 1052/1982 | 100% | 5692 MB | 25 |
| 4 | 8/8 | 508/577 | 1144/1705 | 100% | 6043 MB | 24 |
| 8 | 16/16 | 1110/1170 | 1767/2102 | 100% | 6299 MB | 24 |
| 16 | 32/32 | 1802/2405 | 3021/3361 | 100% | 5858 MB | 23 |
| 24 | 48/48 | 4187/5004 | 5054/5208 | 100% | 3705 MB | 23 |

No knee through 24: p95 turn latency grew 2.6x for 12x concurrency. Throughput peaked at
5.3 turns/second at N=16.

### opencode-go/iceman-contributor-free

| N | turns ok | start p50/p95 | turn p50/p95 | CPU | free RAM | OpenCode servers |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 4/4 | 188/248 | 2170/2192 | 100% | 3835 MB | 22 |
| 4 | 8/8 | 419/480 | 2219/2997 | 100% | 5968 MB | 23 |
| 8 | 16/16 | 900/919 | 2882/13513 | 100% | 6169 MB | 23 |

**Knee at N=8:** p95 turn latency grew 4.51x while concurrency doubled (p50 grew only 1.3x).
The tail, not the typical turn, degraded here, so read it as "one of 16 turns took 13.5 s",
not as a uniform slowdown.

### Pushing past 24: opencode-go/subq-savant-1.4-free

A second run repeated N=24 and climbed 32 and 48 (two rounds each):

| N | turns ok | start p50/p95 | turn p50/p95 | CPU | free RAM | OpenCode servers |
|---:|---:|---:|---:|---:|---:|---:|
| 24 | 48/48 | 4963/6921 | 5383/7281 | 100% | 4807 MB | 23 |
| 32 | 64/64 | 3781/7430 | 5260/8143 | 100% | 2745 MB | 23 |
| 48 | 96/96 | 7689/8291 | 7970/9070 | 100% | 2353 MB | 23 |

No knee at 48: p95 grew 1.11x from 32 to 48 while concurrency grew 1.5x. The N=24 row differs
from the first run (p50 5736 → 5383): run-to-run noise on a loaded machine, so compare shapes,
not single numbers.

## The knee

| Model | Last clean level | Knee | p95 before → after |
|---|---:|---|---|
| opencode-go/subq-savant-1.4-free | 48 | none through 48 | 1902 → 9070 ms over the ladders |
| opencode-go/beam-contributor | 24 | none through 24 | 1982 → 5208 ms over the ladder |
| opencode-go/iceman-contributor-free | 4 | 8 | 2997 → 13513 ms |

## Error messages seen verbatim

**None.** Every turn in every level succeeded, so there is no rate-limit, endpoint, model,
context or auth message to quote, and no backoff was needed. Zero failed turns across 452
turns in the recorded levels. That is itself the finding: the free tier did not refuse a short
turn at up to 48 concurrent ones on this account.

## What this implies for CodeDen defaults

The measurement covers **short, tool-free turns**. CodeDen's real agent sessions are longer,
use tools and grow their context, which this probe does not measure.

| Setting | Default now | What the measurement supports | Recommendation |
|---|---|---|---|
| Factory agent limit (`maxConcurrentSessions`) | 2 | 48 concurrent short free turns completed; p95 stayed around 5 s at 16-24 and 9 s at 48 on a 12-core box | Raise gradually. 16 is the conservative choice, 24 comfortably measured, 48 usable when throughput matters more than latency. Long tool-using turns are unmeasured. |
| Build lanes (`limits.buildLanes`) | auto (11 on this box) | Nothing: builds are local CPU work, not model turns | Leave at auto. On a machine already at 100% CPU, do not raise the agent limit and the build lanes together. |
| Automation concurrency (`maxConcurrent`) | 1 | Each run is an agent session; the same cap applies | At most the session cap. |
| Workers (concurrent agent turns per process) | — | Throughput per turn peaked between 16 and 32 across runs (5-6 turns/second) | Plan for 16 concurrent turns per 12-core machine as the latency-friendly point; 32-48 adds little throughput. |

The practical reading: the provider was not the limit at these levels; the machine was
(100% CPU at every level). On a quiet machine the same ladder should be faster, not slower, so
these are conservative numbers. The one model with a knee, iceman-contributor-free, shows that
tails can degrade sharply at 8 even when p50 does not, so keep p95 in view when raising limits.

## Unmeasured

- Concurrency above 48.
- Long, tool-using turns, large contexts, and multi-turn sessions with growing history.
- Daily or weekly quotas: no limit was hit, so none was learned.
- Other accounts, regions, machines or OpenCode versions.
- Build-lane throughput (local builds, not model turns).
