---
section: added
---

- **Done gate verification on finish and when a PR opens.** For an eligible agent session with a linked issue (and `doneGate` on), CodeDen now checks the done claim: an open pull request, a branch diff that is not empty and touches a path the issue names when it names any, and test evidence. A claim missing something is not recorded, and the session is told exactly what is missing. When the session opens a pull request (or pushes a new head commit), the gate runs in that turn and records its verdict on a notice card; after three failed rounds it stops sending the session back and raises an inbox item instead.
