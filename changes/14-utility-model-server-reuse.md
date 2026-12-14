---
section: fixed
---

- **Utility jobs no longer fail with "Model not found" or start a server each time.** Titles, follow-up suggestions and factory classifications wait for OpenCode's model list before asking (also when a model is chosen in Settings), share one `opencode serve` that closes when idle, and pause for a while after repeated failures instead of retrying for hours.
- **Side jobs never spend on a model you didn't choose.** OpenCode's cheap utility model is only picked when it is free; otherwise OpenCode's own default is used. Follow-up suggestions are skipped for sessions nobody is watching and while another session is running.
