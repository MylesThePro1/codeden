---
section: fixed
---

- **A failed run's Retry no longer says "OpenCode is not installed" while OpenCode is running sessions.** A timed-out or failed check now reports its real failure (with a Check now re-check) instead of an absence, a tool found on disk whose version check timed out counts as present but unverified rather than missing, and a provider with sessions live on the runner is never refused as not installed — "not installed" now means no copy was found on any lookup path CodeDen itself spawns from.
