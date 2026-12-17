---
section: added
---

- **Agents can run long commands in the background.** `run_background` starts a build or test suite in the session's folder and returns immediately; the command keeps running after the turn ends, and CodeDen wakes the session with its result when it finishes. At most 2 run per session (1 while the machine is busy), stopping a session kills their process trees, and long output is kept in full as a log artifact with the tail in the transcript.
