---
section: fixed
---

- **Runner events are never lost when storing them fails.** Events that arrive together are stored in one transaction, and if storing fails the server stops at the first event it could not store instead of acknowledging past it: the runner replays what was not stored, exactly once.
