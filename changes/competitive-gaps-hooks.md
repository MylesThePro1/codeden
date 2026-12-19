---
section: added
---

- **Event-driven project hooks.** `.codeden/project.json` takes a `hooks` list (`post_tool`, `turn_end`, with a command, an optional tool matcher and a timeout; `pre_tool` and `turn_start` are reserved). After a matching tool call or a root turn, CodeDen runs the command in the session's folder on its runner and shows the result as a card in that turn. Hooks are read from the project's own folder, never a session's worktree, never run for read-only sessions or in plan mode, never retried, and are separate from project checks (their own slot and cards, no rounds or build slots).
