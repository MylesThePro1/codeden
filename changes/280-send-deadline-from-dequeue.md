---
section: fixed
---

- **A message's send deadline now covers the send, not the wait before it.** The runner's checkpoint chain could hold a send long enough that the deadline meant for the provider call ran out while the message was merely waiting, and the prompt was aborted. The runner now reports when the send actually begins, and the server starts the send's deadline there; the wait has its own allowance, sized separately from measured waits and sends. A timeout names the step, how long it took, its budget and the wait before it.
