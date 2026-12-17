---
section: changed
---

- **ACP agents resume without replaying their history, get the session's extra folders, and are closed cleanly.** When an ACP agent supports `session/resume`, CodeDen uses it instead of `session/load`, so resuming a session reconnects without the agent streaming its whole history back (the history is dropped anyway, but it costs time and tokens). Agents that advertise `additionalDirectories` now receive the session's extra workspace roots, and agents that advertise `session/close` are told when CodeDen closes the session.
