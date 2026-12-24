---
section: fixed
---

- **The app you test from the factory never outlives CodeDen.** It ends with what it started, also when CodeDen is killed from the task manager, and what is left after a crash is ended at the next start.
- **Stopping that app leaves your own programs alone.** An editor or browser it opened, other programs with a window, and databases keep running. If CodeDen can't tell whether something belongs to the app, it leaves it running and tells you in the app panel.
- **Stopping the app works on a busy Windows computer.** It gave up after two and a half seconds, which could leave the app running with nothing to stop it.
