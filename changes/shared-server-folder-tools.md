---
section: fixed
---

- **Sessions in the same folder keep their own CodeDen tools.** On a shared OpenCode server, tools are registered per folder, so a delegate child working in its parent's folder replaced the parent's tools with its own (a PM could lose `start_session`). A session that registers tools now never shares a server with another live session in its folder; sessions in different folders still share.
