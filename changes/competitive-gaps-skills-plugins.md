---
section: added
---

- **Project skills and plugin manifests.** A repository can keep skills in `.codeden/skills/<name>/SKILL.md`: they appear in the composer's `/` menu on every provider, are indexed in the session's prompt, and `/name args` expands to the skill's text before the message reaches the provider. A `.codeden/plugins/<name>/plugin.json` manifest (`name`, `version`, `entry`, `hooks`, `skills`, `tools`) is validated before it contributes anything, and its skill folders join the same list. No marketplace: installing and approving a plugin stays a user-run action.
