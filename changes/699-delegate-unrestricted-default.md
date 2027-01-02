---
section: fixed
---

- **Delegated children inherit an Unrestricted default.** When the user's default permission level (or the project's override) is Unrestricted, a non-read-only `delegate_task` child now starts Unrestricted even if its parent is lower, so an agent started under a stricter level no longer caps its workers at that level. Deliberately read-only children (the `architect` and `review` presets, or an explicit `read_only`) stay read-only and never ask for approval. On lower defaults the old rule still applies: a child never exceeds the lower of the parent, the requested level and the preset's cap.
