---
section: fixed
---

- **Provider sessions no longer time out while starting under load.** Fixed waits on the start path were mapped: `opencode serve` keeps a slow-start retry (60 s, then 5 min more on the same process) with no single 20 s wall; the runner bounds concurrent boots through a queue that waits its turn and advances past a failed or slow start instead of head-of-line blocking; adaptive start budgets grow with queue depth (min 10 min); queue waits over 5 min and hung opens (2 min) fail with step/elapsed/retry affordances instead of bare errors.
- **Wedged OpenCode servers drop and restart.** A server that stops answering is closed and the next message or job starts a fresh one and resumes the same session, with the runner's heartbeat detecting an alive-but-dead process.
- **OpenCode keeps per-session private serves (deviation).** `opencode serve` is not shared across sessions because its MCP servers are process-wide config and each session carries its own role-scoped token; sharing would cross-bleed. Idle close (#4) and the boot queue mitigate process count.
- **Load gate:** 30 concurrent Fake-provider sessions complete with zero start-timeout failures (sessionMs median 14751.9 ms, p95 20380.7 ms); see `docs/load-gate-114.md`.