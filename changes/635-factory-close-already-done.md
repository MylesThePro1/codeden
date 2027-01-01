---
section: fixed
---

- **The factory closes issues whose work is already done when the builder proves it.** An analysis or reproduction that reports the change as already on the base branch with verified evidence (the fixing commit and a test that passes now) now comments with that evidence, closes the issue as completed, clears the inbox item and releases issues depending on it. Without both pieces of evidence the item still stops and asks a person. A failed comment or close is retried on later loop checks without repeating the comment.
