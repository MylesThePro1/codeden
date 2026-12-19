---
section: added
---

- **Shared skills and memory across a project group (opt-in, #199).** A group can now share its skills with member projects' agent sessions and one memory store between their sessions, both off by default and both refusable per project in Settings → General. Group memory is entries, not a blob: a write is staged with its source project and session, shown on the Control page, editable, and only shared after review. A session reads shared entries through its model data policy, checked at read time against each source project's training block, so one project's private content never reaches a may-train model because another project opted in; a may-train model reads the shared store only when every source allows it. Skills are written into a session's own worktree or sandbox clone only (never the user's checkout), hidden from git, and a project's own skill of the same name wins.
