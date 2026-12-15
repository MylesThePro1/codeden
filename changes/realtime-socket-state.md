---
section: fixed
---

- **The sidebar no longer sits on “Connecting…” after a recovered resync.** When a snapshot reload and its first retry both failed, the retry loop marked the connection closed and never restored it when a later attempt succeeded — an already-open socket sends no new greeting to correct it. The last reported socket state is now restored on recovery (still connects via #65's follow-up heartbeat work), a dropped socket reads “Reconnecting…” instead of “Connecting…”, and a replaced socket's late close can no longer cancel its successor's greeting timeout.
