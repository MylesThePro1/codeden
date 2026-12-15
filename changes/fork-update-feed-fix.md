---
section: fixed
---

- **No phantom update to the official build.** The desktop app's update links and release notes now point at this fork's own releases, and fork `mine.N` builds order correctly against the plain release of the same base: `0.13.2-mine.2` is newer than `0.13.2`, which stays newer than `0.13.2-mine.1`, while an equal or ahead build shows no update. The next desktop build is `0.13.2-mine.2`.
