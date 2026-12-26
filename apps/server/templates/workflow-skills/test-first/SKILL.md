---
name: test-first
description: When adding behaviour or fixing a bug in code that has tests, write the failing test first.
---

# Test first

1. Find how this project tests: the command, the folder, a nearby test to imitate.
2. Write one test for the next piece of behaviour, through the public interface. For a bug,
   the test reproduces it.
3. Run it and read the failure. It must fail because the behaviour is missing, not because of
   a typo, an import or setup. A test that passes right away proves nothing: fix it.
4. Write the smallest code that makes it pass. No extras.
5. Run it again, then the tests around it.
6. Tidy up while they stay green, then repeat from step 2: edge cases, errors, empty input.

Never weaken, skip or delete a test to get green, and never hard-code what it expects. If a
test is wrong, say why before changing it.

**Evidence:** you saw the test fail for the right reason, then pass, both from a real run.

**Skip when:** there is nothing to assert (docs, comments, styling, plain config), the
project has no way to run tests (say so and check by hand), or it is a throwaway experiment.
