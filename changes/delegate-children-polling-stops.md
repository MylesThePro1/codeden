---
section: fixed
---

- **The delegate children panel no longer refetches every 3 seconds once every child has delivered its result.** Polling keeps going while any child is still running or done, a session with no children yet keeps checking so the first delegation shows up, and a later delegation that is refetched resumes polling.
