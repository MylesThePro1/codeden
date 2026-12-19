---
section: fixed
---

- **The factory follows the replacement PR after an automatic revert.** When a reverted item's builder opened a corrected PR, the item stayed linked to the original merged PR: the replacement couldn't go through review and merge, and stopping the builder marked the item merged although its change had been reverted. The item now takes the builder's open PR (even when the session still carries the old merged one), and the reverted PR is no longer the item's, so it can't finish it.
