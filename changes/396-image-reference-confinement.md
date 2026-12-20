---
section: security
---

- **Image references stay in their session.** `generate_image` reference images are now limited to the session's working directory, the temp folder and its own CodeDen artifacts (or a shared artifact of its project), the same rule attachments follow. Another session's stored artifact is refused instead of being copied into the generated image.
