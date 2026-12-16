---
section: fixed
---

- **Provider sessions no longer time out while starting under load.** Fixed waits on the start path were mapped and turned into adaptive budgets: `opencode serve` keeps its slow-start retry (20 s, then 60 s more on the same process) and no single hard 20 s wall fails a merely slow start; the runner opens only a few agents at once through a boot queue that waits its turn and advances past a failed or slow start instead of head-of-line blocking; every timeout path reports the step, elapsed time and a Retry affordance instead of a bare error.
- **Wedged OpenCode servers drop and restart.** A server that stops answering is closed and the next message or job starts a fresh one and resumes the same session, with the runner's heartbeat detecting an alive-but-dead process; per-session private `opencode serve` processes are retained because OpenCode's MCP servers are process-wide config and each session carries its own role-scoped token (shared across sessions would cross-bleed).
- **Load gate:** 30 concurrent sessions (Fake provider, perf-bench) start with zero start-timeout failures; see PR for p50/p95.
