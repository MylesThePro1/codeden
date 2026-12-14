---
section: fixed
---

- **Approvals no longer outlive their session.** When a session completed, failed or was stopped, its pending approvals are now cancelled and leave the inbox at once, instead of staying open as a prompt nothing could answer until CodeDen restarted. They are never approved for you — they simply expire — and an approval orphaned by an older build clears itself the next time CodeDen starts. A deferred `ask_user` question on a failed session still stays answerable: its answer arrives as a message and revives the session.
