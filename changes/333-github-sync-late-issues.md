---
section: fixed
---

- **A late-listed GitHub issue is no longer skipped after a long poll.** The sync re-reads two minutes behind its cursor, but one poll could move the cursor further than that (quota pacing stretches the interval), so an issue GitHub listed late could fall outside the next window and never be listed again. The cursor now advances by at most the overlap per poll, which adds no requests while polls are short.
