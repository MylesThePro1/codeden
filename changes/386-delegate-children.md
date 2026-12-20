---
section: added
---

- A parent session now shows its delegate children (goal, provider/model, live status, ledger cost and a link to each child) in a panel under the thread, grouped by group and kept after delivery.
- Added a read-only HTTP route (`GET /api/sessions/:id/delegates`) and MCP tools (`list_delegate_children`, `get_delegate_children`, `delegate_children`) exposing delegate children.