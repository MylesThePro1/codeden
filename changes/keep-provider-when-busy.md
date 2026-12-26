---
section: fixed
---

- **A busy computer no longer moves sessions to another model.** When a provider's check timed out, CodeDen treated it as having no free models and moved its sessions elsewhere for good. It now keeps the last good result, checks again soon, and lets those sessions wait on their own model.
