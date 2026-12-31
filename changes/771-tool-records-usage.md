---
section: fixed
---

- **Usage: CodeDen counts the whole of its DeepAI, Freebuff and freecode turns from the tools' own records.** Turns whose CLI run was stopped or whose result line never arrived were under-counted (DeepAI's interrupted runs alone left about two thirds of the recent tokens out), Freebuff's CLI chats reported nothing at all, and freecode's work went unattributed when its wake marker didn't arrive in a tool part. Each turn now reads its per-call split from the tool's own session file, CLI log or message table — opened read-only — and turns that carry only an estimate are filled from the same records when the server starts, without ever replacing a figure the provider reported or double counting. Chats that are not CodeDen's own work are not counted.
