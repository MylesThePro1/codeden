---
section: added
---

- **Recorded app tests in the browser.** Agents and the browser panel can run a saved step list against the app with real assertions and one pass/fail record: `goto`, `click`, `fill`, `assertText`, `assertSelector`, `assertStatusBelow`, `assertNoConsoleErrors` and `screenshot`. The steps live in `.codeden/project.json` (`appTest`) or are passed for a one-off run; the target is an explicit URL, the saved one, or the project's dev server, started for the run and stopped after it (a port already in use fails naming it). The first failure stops the run with the step and its bounded evidence. Screenshots are saved as artifacts, and the run is kept as an event plus projection, so it survives a restart and feeds Proof. Console and network evidence is bounded and redacted. It is a smoke run, not a replacement for the project's own test suite.
