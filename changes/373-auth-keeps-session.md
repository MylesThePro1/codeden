---
section: fixed
---

- **A sign-in failure no longer ends a session.** When a provider refuses a turn because its account isn't signed in ("Account authentication is unavailable"), the session now stays idle and usable instead of being marked failed, with one inbox item per provider naming the login command: after signing in, the next message continues where it stopped. A factory session still hands its work elsewhere and leaves the provider out until its login changes. A queued message that can't be sent for the same reason waits instead of failing the session.
