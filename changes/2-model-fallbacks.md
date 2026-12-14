---
section: added
---

- **Model fallbacks per role.** Each role (orchestrator, project managers, agent sessions) can name an ordered list of extra models, and a project can add its own in `.codeden/project.json` (`fallbackModels`). When the model a session runs on hits its usage limit, it moves to the next one that is ready and sends the message again, keeping its session, branch and history.
- **Limits are tracked per provider and model.** One limited model no longer blocks the other models of the same provider (`opencode/x` and `opencode-go/x` count separately).
