---
name: debug-root-cause
description: For any bug, failing test or unexpected output, find the cause before changing code.
---

# Debug to the root cause

1. Reproduce it. Note the exact command, input and error text. If you cannot reproduce it,
   gather more (logs, versions, environment) before touching code.
2. Read the whole error and stack trace. Check what changed recently (`git log`, `git diff`).
3. Trace the bad value backwards from where it shows up to where it first becomes wrong.
   Compare with a similar path that works.
4. State one hypothesis: "X happens because Y".
5. Test it with the smallest probe (a log line, a focused test, one changed input). Change
   one thing at a time.
6. If disproved, undo the probe and form a new hypothesis from what you learned.
7. Fix at the source, not where the symptom appears. Add a test that fails without the fix.
8. Remove your probes. Check the other callers for the same fault.

After three failed fixes, stop: your model of the system is wrong. Reread the code, or
report what you know and ask.

**Evidence:** you can explain the cause, and the reproduction now passes.

**Skip when:** the message itself names a trivial fix (a misspelled name, a missing import).
