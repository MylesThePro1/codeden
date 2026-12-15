---
section: changed
---

- **Fewer approvals for read-only PowerShell.** `Get-Content`, `Get-ChildItem`, `Get-Date`, the filter, format and object cmdlets, and their aliases count as reads, so they run outside the worktree without asking, and so do their script blocks when every command in them reads or is an expression. A block that can run or write something, `ForEach-Object -MemberName`, method calls, writes, deletes, force pushes, secrets and sign-ins still ask.
- **Full keeps asking for the truly dangerous set.** At Full, secrets and credentials, writes or deletes outside the worktree, force pushes and other destructive git, sign-ins, downloaded code, publishing, deploying, posting messages and destructive database commands still ask; ordinary commands, installs, edits and test runs don't.
- **Full reads CodeDen's home and other sessions' worktrees.** A read-only `git -C <home>/wt/<project>/<id> status` (or `log`, `diff`, `show`) and reads of files there run at Full; Auto still asks and read-only sessions refuse them. Credential and secret-looking files stay gated at every level.
- **Approvals say what they mean.** Each approval card states what happens if you approve, what could go wrong, and whether it can be undone.
- **The same request is asked once.** A request a provider sends twice gets one card, and its answer goes to both.
- **Agents write small scripts instead of long one-liners.** The agent instructions prefer a short script in the workspace, which is easier to review and approve.
