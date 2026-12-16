---
section: fixed
---

- **GitHub sync respects the rate limit.** PR refreshes are paced by tier (session-linked settled PRs every 4th poll instead of every poll, unlinked ones every 16th), projects are staggered deterministically, and intervals stretch as the remaining quota falls — comment fills are shed first. When the limit is hit, the GitHub tab shows the pause, the reset time and the last successful sync, and PR rows are marked stale instead of showing frozen check/merge state as live.
