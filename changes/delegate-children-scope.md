---
section: fixed
---

- **Agents can only list delegated work from their own project.** `list_delegate_children` and its aliases now refuse a session id that belongs to another project, the same check `delegate_task` already had.
