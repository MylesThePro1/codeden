---
section: security
---

- **Sharing or publishing a secret under a harmless name is refused.** `share_to_chat` and `attach_evidence` now scan the contents of text files for secret patterns and refuse with `403 secret_file`; artifacts are scanned when saved, and binary files are left alone.
