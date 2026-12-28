---
section: security
---

- **Agent config, project files and vision files check the resolved path.** Memory references, project skills and plugins, `.codeden/project.json`, dev-server settings and vision files are refused when a symbolic link or junction would lead them outside their folder or into `.git`. Path checks now also recognise Windows' other names for `.git` (`.git.`, `.git ` and short names such as `GIT~1`), and unreadable vision files fall back to protecting every path.
