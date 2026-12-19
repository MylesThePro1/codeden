---
section: fixed
---

- **The orchestrator and PMs on Cursor can call CodeDen's tools again.** They ran in Cursor's read-only `ask` mode, which tells the model not to call tools that change anything, so it refused `ask_pm`, `message_pm`, `create_project` and the rest and asked you to switch to Agent mode, which these roles can't. They now stay in Cursor's `agent` mode, also when an earlier conversation saved in `ask` is resumed. They are still read-only: CodeDen's policy refuses their edits and writing commands as before. Agent sessions at the Read-only level still run in `ask` mode.
