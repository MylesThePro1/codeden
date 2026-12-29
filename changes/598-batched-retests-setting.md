---
section: added
---

- **Opt-in batched merge-queue re-tests.** `.codeden/project.json` accepts `batchedRetests` (off by default). When turned on, the factory's merge queue stacks ready pull requests with the same re-test reason, runs one CI run on the stack head, and merges the stack in order when green; a red stack falls back to per-PR re-tests from the first red one, and revert pull requests are never batched. Off (the default), the merge queue re-tests each pull request as before. CodeDen reads the setting from the project's own folder.
