---
section: added
---

- **Diagnostics read-model.** `GET /api/diagnostics` returns session counts by provider and tool-call latency percentiles (p50, p90, p95) computed only from calls that report a duration, with the sampled and total call counts and their coverage beside them. It is read-only and adds no telemetry.
