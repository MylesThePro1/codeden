---
section: fixed
---

- **Large databases stay responsive.** Archived sessions older than 30 days are now compacted out of the hot tables into recoverable gzip archives, their transcripts are restored automatically when read or unarchived, and search backfill yields to active HTTP requests and shrinks its batches when work runs slow. Indexes cover the archive, session and artifact lookups this relies on, so long-lived databases no longer stall health checks behind background catch-up.
