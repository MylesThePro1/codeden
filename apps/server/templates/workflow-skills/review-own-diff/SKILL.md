---
name: review-own-diff
description: Before committing or handing off code changes, reread your whole diff as a critic.
---

# Review your own diff

1. Get the full diff (`git status`, `git diff`, plus new untracked files).
2. Read every hunk as if someone else wrote it and you have to approve it.
3. Look for:
   - anything the task did not ask for: stray edits, reformatting, refactors;
   - leftovers: debug prints, commented-out code, TODOs, temporary files;
   - wrong or missing handling of errors, empty values, concurrency, paths on other systems;
   - secrets, unchecked input, destructive operations;
   - callers, types, docs or tests the change should have updated;
   - names and style that differ from the surrounding code.
4. Fix what you find. Remove only your own changes, never someone else's work.
5. If you edited anything, run the checks again (see `verify-done`).

**Evidence:** you read the actual diff output, not your memory of it, and every changed file
is there on purpose.

**Skip when:** there is no diff.
