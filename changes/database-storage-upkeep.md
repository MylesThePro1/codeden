---
section: added
---

- **Storage upkeep keeps `codeden.db` from growing without bound.** A new `storage` section in `settings.json` controls the background upkeep: redundant event payloads are compacted after 7 days (replaced by a small `{"compacted":true,"bytes":N}` stub) and pruned after 90 days, and oversized event payloads are bounded to 256 KiB, all while conversations and the readable transcript are kept unless you turn on `pruneChatHistory`.
- **New offline command: `codeden db stats` and `codeden db maintain`.** `codeden db stats` shows what fills the database; `codeden db maintain` compacts and prunes it with a consistent backup taken first, refuses to run while the server is up, and vacuums the file to return the freed space.
