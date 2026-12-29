---
section: added
---

- **Batched merge-queue re-tests.** With `batchedRetests` on, the merge queue stacks ready pull requests with the same re-test reason, runs one CI run on the stack head, and merges the stack in order when green. A red stack head merges the green pull requests below the first red one on that result and re-tests the rest one by one; a push to a pull request in the batch, an outside merge or close, or a lost approval clears the batch from that pull request upward, and revert pull requests are never batched.
