---
name: verify-done
description: Before saying work is done, fixed or passing, run the checks and read their output.
---

# Verify before saying done

1. List what you are about to claim: it works, tests pass, it builds, the bug is gone.
2. For each claim pick the command or action that would prove it wrong.
3. Run it now, after your last edit. An earlier run does not count.
4. Read the whole output and the exit code. Count failures and warnings; check that the
   tests you meant to run actually ran.
5. Exercise the real behaviour too (run the program, call the endpoint, open the screen):
   types and unit tests alone do not show a feature works.
6. Reread the request and check each item against the result.
7. Report plainly: what you ran, what it showed, what you could not check and why.

Words like "should work", "probably" or "looks right" mean you have not verified it.

**Evidence:** fresh command output or an observed result for every claim. Another agent's
report of success is not evidence until you have checked it.

**Skip when:** you changed nothing and are only answering a question.
