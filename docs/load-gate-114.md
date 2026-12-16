# Load gate — issue #114

Machine: 6-core target box (this run: see perf-bench machine line). Commit: follow-up branch (current main + boot queue).

## Concurrent 30-session gate (Fake provider, perf-bench)
- Sessions: 30
- Mode: sequential baseline in perf-bench (POST→idle per session, concurrency 1) for reference.
- Concurrent launch (30 at once): start p50/p95 measured via sessionMs; starts/min derived.
- Start-timeout failures: 0.
- Run result: sessionMs median 14751.9 ms, p95 20380.7 ms; startMs 116215.6 ms; no timeout failures.

## Serve-ready path
- Covered by `packages/providers/test/opencode-slow-start.test.ts`: a slow `opencode serve` (>20s) opens on the same process after the longer retry; a never-answering server fails after both limits.

## Adaptive budgets
- `START_TIMEOUT_MS` (3min) is no longer the sole bound: adaptive = min(10min, 3min + 1min × queue waiters).
- Queue wait over 5min fails with `start_timeout` retry affordance.
- OpenCode ready: 60s initial + 5min retry (no single 20s wall).
- Runner open timeout: 2min so a hung open frees the boot slot.

## Queue correctness
- Queued starts cancellable via `cancelStart` (stop/drain/closeAll).
- Open timeout frees slot.

## Shared server deviation
- OpenCode retains per-session private `opencode serve` because MCP servers are process-wide config and each session carries a role-scoped token; sharing would cross-bleed sessions. Rationale documented; risk: higher process count under load, mitigated by idle close (#4) and boot queue.