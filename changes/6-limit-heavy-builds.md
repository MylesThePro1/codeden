---
section: added
---

- **A project limits how many heavy builds run at once.** `maxConcurrentBuilds` in `.codeden/project.json` (1 to 20, default 1) caps concurrent check runs across all of a project's sessions. The rest wait in line, oldest first, and their card says where they are ("Waiting for a build slot (2 in line)"). Stopping, archiving or messaging the session takes a waiting run out of the line.
