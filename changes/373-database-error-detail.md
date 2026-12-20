---
section: fixed
---

- **A database error now says what really failed.** "Failed to execute statement" alone was all a session showed, though the driver's code, message and statement were wrapped inside it. CodeDen reads the whole error chain now: the session's reason keeps the original words and adds the SQLite code and meaning (for example `SQLITE_BUSY (another process holds the database)`) and the failing statement. Contention continues the session as before; a full disk or an oversized value is no longer retried as if it were contention, and fails with that reason instead.
