---
section: fixed
---

- **Pull requests agents open themselves reach your inbox.** When an agent made its own branch and ran `gh pr create`, CodeDen didn't know whose pull request it was, so there was no "Ready for review" and no link on the session. CodeDen now finds the session whose command opened it. Pull requests that are open today are linked after the update, without a burst of notifications.
- **A session with several pull requests isn't closed by the first merge.** Each one gets its own inbox item, and the session is marked done when none is open any more and one has merged. A session on an issue is ended, and its issue resolved, only by a pull request from its own branch or one that names the issue, and never while messages are still queued for it.
