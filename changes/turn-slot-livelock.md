---
section: fixed
---

- **Queued starts no longer lock up the server.** When two or more agent starts were waiting for a turn slot, the server could spin forever: it answered nothing and started no new turn. A start now keeps its place in line while it asks for a slot (#459).
