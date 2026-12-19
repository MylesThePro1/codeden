---
section: fixed
---

- **The runner no longer saturates a core while agents stream output.** Streamed deltas from one event-loop turn are coalesced into a bounded journal append (at most 16 records or 128 KiB), and records reach the server only once they are on disk. When a period was busy, the runner log now reports event-loop lag, journal append and replay time, and queued bytes, so a stuck runner can be diagnosed from its own log.
