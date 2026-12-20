---
section: fixed
---

- **Each thread keeps its own todo list.** A subagent's `todowrite` no longer lands in the parent thread's list: every thread starts and updates its own todo item, and each one is completed (or cancelled) when its thread ends.
