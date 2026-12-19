---
section: fixed
---

- **Queued messages no longer sit for days.** A message queued behind a turn is now delivered whenever its session is settled, even when the event that would have sent it was lost, and a failed delivery always retries with a growing delay instead of waiting silently forever. A watchdog reconciles the queue on start and every 30 seconds, closes a turn the runner no longer has, and drops phantom turn waits, so an idle session can never keep a queue blocked. The tray shows why delivery is held and when it retries.
- **Send now always works.** The queued-message tray offers Send now in every state: it steers a running turn, interrupts a turn that cannot steer (the queue goes next, nothing is sent twice), and delivers the queue on an idle session.
