---
section: fixed
---

- **A tool schema that some providers refuse is gone.** `delegate_task`'s `outputSchema` parameter described itself as an unlimited JSON value, which serializes to a schema that references itself; providers that reject recursive schemas ended the session when it was listed. It now takes a JSON Schema object (or boolean) with its nested parts unconstrained on the wire, and the full schema is still validated with Ajv when a child starts and reports. A test checks that no CodeDen tool schema is recursive.
