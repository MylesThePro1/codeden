---
section: added
---

- **Heavy builds wait in one machine-wide line, and worktrees share their build caches.** Settings → General → Agent sessions → **Build lanes** (Automatic by default) caps how many Gradle, Kotlin or full test-suite runs execute at once across every project, not just within one, and projects take turns so none monopolises the machine; a waiting run's card says how many are ahead and how many lanes there are. Automatic is generous on purpose (one per core but one), so it never lowers the concurrency a busy machine already runs at. A project can opt into shared build caches in `.codeden/project.json` (`sharedCargoTarget`, `gradleBuildCache`, `sccache`): its worktrees then reuse one Cargo target directory, Gradle's content-addressed cache is turned on for its checks and setup, and `sccache` wraps Rust builds where it is installed. Maven and pnpm caches are already shared per user.
