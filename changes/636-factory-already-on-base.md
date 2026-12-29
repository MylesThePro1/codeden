---
section: fixed
---

- **Factory: resolve rebuilds whose change is already on the default branch.** A rebuilt factory item whose builder finds the change already on the default branch can report it with `factory_report_already_on_base` instead of opening a replacement pull request. The factory comments on and closes the old pull request, settles the item as already done, retries a failed close on later ticks, and stays within the existing three agent rebase requests and one rebuild per item. Protected-area pull requests still stay escalated for a person to merge.
