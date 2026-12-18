---
section: added
---

- **Unrestricted permissions**, a level above Full that never asks for approval, for the session and every subagent or child session it starts. It is opt-in only, behind a danger warning and a confirmation, and never a default: the agent can act anywhere on the machine. It still refuses CodeDen's own home and credential files, agent CLIs' logins, agents' own allow-lists, secrets files and actions the classifier can't read, and every action it auto-approves is recorded in the transcript's audit trail (search "Unrestricted").
