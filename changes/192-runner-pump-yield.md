---
section: fixed
---

- **A streaming session no longer keeps the runner's event loop to itself.** The session pump yields to the event loop every 64 events, so a provider's buffered burst can't starve timers, sockets and commands. When a period was busy, the runner log now reports event-loop lag, journal append and replay time, and queued bytes, so a runner that stops answering can be diagnosed from its own log.
