---
section: fixed
---

- **A failed send keeps the composer's attachments.** When a message doesn't send (the runner restarts, the session ended or was archived, the network drops), its text and every attached file and image come back to the composer with their thumbnails intact, instead of only the text returning and the attachments being lost. A successful send still clears the draft and lets go of its previews, and queued or steered messages behave as before.
