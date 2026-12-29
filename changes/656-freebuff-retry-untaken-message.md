---
section: fixed
---

- **Freebuff turns no longer fail as `freebuff_quiet` when the app never takes the message.** On a loaded machine Freebuff could show its ready prompt yet swallow what was typed into it, ending the turn after one try. CodeDen now waits for the chat to show the message, retries in a fresh CLI run up to twice, and only then fails the turn.
