---
section: fixed
---

- **Factory UI evidence accepts screenshots committed in the PR.** The `ui_evidence` merge gate now also passes when a PR that changes UI files references a committed screenshot image from the PR body (the file is in the PR's changed files), so builders on providers without the `attach_evidence` tool can satisfy the gate. Screenshots attached with `attach_evidence` remain the primary evidence.
