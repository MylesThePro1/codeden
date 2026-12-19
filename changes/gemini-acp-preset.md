---
section: added
---

- **A Gemini CLI preset for ACP agents.** Settings → Providers → Add ACP agent offers a Gemini CLI preset that fills its id, name, command (`gemini`) and argument (`--acp`); the generic ACP client then negotiates what it supports, and CodeDen reuses its login without ever calling `authenticate`.
