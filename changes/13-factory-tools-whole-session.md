---
section: fixed
---

- **Factory sessions keep their report tools.** A factory builder is offered `factory_report_reproduction` and `factory_submit_analysis` for its whole session, not only while its work item is building when the provider opens: a session opened before its step starts can still report, so a step no longer stalls while the factory retries with new sessions.
