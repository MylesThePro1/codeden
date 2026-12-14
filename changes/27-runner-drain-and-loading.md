---
section: fixed
---

- **A start during a runner restart waits instead of failing.** A session started while the runner is draining (an update or shutdown finishing its turns) or not connected yet goes to the queue with the reason shown, and starts automatically when the runner is ready. It is the same session, so a retry never opens a second one.
- **Chats load in bounded pages.** Opening a session at a search hit no longer reads from that item to the end of the session; the session list and a chat fail after a bounded wait with a Retry button instead of spinning forever.
- **Faster transcripts.** Transcript pages and turns read their rows through new indexes, so opening a chat stays quick with many sessions and a large event log.
