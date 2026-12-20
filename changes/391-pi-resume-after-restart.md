---
section: fixed
---

- **Pi keeps its conversation after the agent process restarts.** When Pi exits mid-session, the next message resumes the session file Pi created instead of starting fresh, and the session reports the live process's file so a later resume points at the right conversation.
