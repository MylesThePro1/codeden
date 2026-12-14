---
section: added
---

- **Model failover.** Each role (orchestrator, project managers, agents) can list the models it may run on, in order (`Settings → Providers → Defaults per role`, and a project's own list in the project's settings). When one hits its usage limit, CodeDen moves the role to the next model and sends the message again. On the same provider the conversation is kept: its history, branch and task stay. The chat and the inbox say which model it moved to and why.
- **Limits are tracked per model.** `opencode/x` and `opencode-go/x` count separately, so one free model at its limit no longer blocks the others on the same provider. The factory's builder and reviewer lists (`Builder/Reviewer fallback models`) use the same tracking: a limited model gives way to the next instead of stopping the provider.
- **When every model is limited**, the message waits and is tried again when the earliest limit resets; the notice says when. A sign-in error or a broken prompt never causes a switch.
- **Model names are checked when chosen.** A bare name such as `subq-savant-1.4-free` is matched to the full id it can only mean, or refused with suggestions. Opening an old session repairs a model name the provider has renamed.
