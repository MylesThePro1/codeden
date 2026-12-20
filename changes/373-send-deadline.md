---
section: fixed
---

- **Sending a message no longer fails at a fixed 30 seconds.** The deadline covered the runner's checkpoint wait as well as the provider's send, so on a loaded machine a turn that was merely waiting timed out and the prompt was aborted. The deadline is now sized from recent measured send times and the sends in flight, with a two-minute floor and a five-minute cap, and a timeout names how long it took and the budget it used.
