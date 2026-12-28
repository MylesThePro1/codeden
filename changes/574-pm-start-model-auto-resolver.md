---
section: changed
---

- `start_session` now accepts `model: "auto"` and resolves it through task routing (rules, then measured outcomes, then default) without starting inference, recording the choice and reason on session start metadata.
