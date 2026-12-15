---
section: added
---

- **Finish and pause: restart your PC without losing the factory's work.** The kill switch's drain ("Finish current work, then stop") now has a **Finish and pause** switch, per project and for every factory at once (Settings → General, beside the global kill switch): the work in flight finishes its pipeline, the queue is saved, and each factory resumes by itself the next time CodeDen starts, e.g. after a PC restart. Before, a drain stopped the factory for good and you had to resume it by hand. Releasing the kill switch or choosing Stop now cancels the pending restart. The drain chip and the drain's inbox notice say when a restart is saved, and the API's `POST /api/projects/:id/kill-switch` takes `resumeAfterRestart` with `mode: "drain"` (`POST /api/factory/finish-and-pause` does it for every factory).
