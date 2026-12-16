---
section: fixed
---

- **Runner journal failures now recover cleanly.** When writing to the runner's event journal fails, the runner stops writing, ignores late acknowledgements and shuts down so the next runner recovers sequence numbers from disk, instead of sessions being reported crashed or the runner throwing from a background timer.
