---
section: fixed
---

- **Less blocking while several agents stream at once.** Streamed records from the same event-loop turn are appended to the runner journal together, up to 16 records or 128 KiB, and delivered after the write. On a machine where each synchronous append costs about a millisecond, 700 streamed records took 841 ms one at a time and 58 ms batched. Nothing durable is dropped: a larger record is written on its own, and anything appended after them goes first, so sequence order is kept.
