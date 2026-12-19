---
section: added
---

- **Gemini CLI as a built-in provider.** `gemini` is detected on PATH and driven through its ACP server (`gemini --acp`): sessions, resume, plan mode, MCP tools and the models it reports, plus its model aliases until a session lists the account's own. Setup reads its sign-in state from Gemini CLI's own settings (the selected method, the account email, whether its OAuth file exists) and never reads or copies credentials; CodeDen never calls `authenticate`, so the login method the user chose is left alone. Sessions run in Gemini CLI's `default` approval mode, never `--yolo`, and an admin policy keeps its allow-lists from bypassing CodeDen's approvals while the user's own deny rules still apply.
