---
name: plan-first
description: Before a change spanning several files or with unclear requirements, understand it and plan.
---

# Plan first

1. Restate the goal in one or two sentences, including what must not change.
2. Read the code the change touches: the entry point, its callers, its tests. Find an existing
   helper or pattern before inventing one.
3. List what you still do not know. Answer it from the code first. Ask the user only what the
   code cannot tell you and that would change the design; give your recommended answer with
   each question. If nobody can answer, state your assumption and go on.
4. Write a short plan: ordered steps, each naming its files and how you will check it. Keep
   every step small enough to verify on its own.
5. Name the risks: data loss, broken callers, security, platform differences.
6. Then implement one step at a time (see `test-first`). When the code contradicts the plan,
   stop and revise the plan instead of patching around it.

**Evidence:** every step names real files and functions you have opened, and has a check.

**Skip when:** the change is small and obvious (a typo, one line, a rename), or the user gave
an exact plan already.
