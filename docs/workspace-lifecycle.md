# Workspace lifecycle and runner operations

## Upgrading

CodeDen applies retention policy 2 to existing homes, including homes that previously disabled inactivity cleanup. Back up the CodeDen home and the repositories before upgrading. Open **Settings → Storage & runners** to change limits or pin a task. Clean tasks with an open PR may be released. The PR and remote branch stay intact.

| Event | Default action |
| --- | --- |
| First minute after launch and every five minutes | Reconcile release intents and check eligible directories and idle compute |
| 15 idle minutes | Pause unused sandbox compute and keep its disk |
| 30 minutes after merge or 24 hours of inactivity | Release an eligible local checkout |
| Archive or Finish and release | Attempt immediate release. Finish keeps the conversation visible |
| Disk below 10 GiB free or workspaces at 20 GiB logical | Sweep eligible work, queue blocked starts and recheck admission |
| 30 days after a release | Optional retirement of a verified, generated, merged local branch |

Logical sizes include hard-linked files. Deleting them may free fewer bytes. The dashboard shows disk free space, database, artifacts, trash, local task branches, checkpoint counts and a preview. Scans can lag file changes by five minutes. Pinned tasks, offline runners, open terminals or browsers, supervised processes, outstanding work, unrecognised folders, changed branches, hidden Git state and local changes require attention. An open terminal can block cleanup even if its conversation looks idle. Close it before retrying. Ignored build and dependency directories are disposable. Keep personal files outside them.

## Recovery

The session event log records the owning task, dependent conversations, checkout and release intent. Stopped conversations no longer hold a directory indefinitely. The server serializes transitions, checks users before removal and updates affected sessions together. The runner checks the repository, registration, branch, exact HEAD, index, files and local users before removing an owned checkout. Worktrees move to the existing Windows-safe trash where supported. CodeDen revisits pending releases after restart. A new Factory review uses a separate checkout at the candidate revision.

**Save and release** is deliberate. Inspect changes first. Git objects under `refs/codeden/recovery/` keep HEAD and the approved working tree and index, including untracked files. Do not save secrets. Git file content is subject to repository filters. Ignored files, timestamps, permissions outside Git's model and empty directories are outside this record. Back up the common Git directory with the CodeDen database. Deleting the repository loses its recovery objects. A normal archive never approves a dirty save. Forced discard is irreversible.

Restore from Storage & runners or send a message. A missing local branch can be recreated from the saved SHA. A moved branch or missing recovery object blocks restore. For a merged PR, use **Continue from latest** to open a new task with the previous PR and session as context. Review older sessions without starting compute. Pre-upgrade removals have no saved SHA and require the original branch.

### Moving a task to a fresh Upstash Box

Choose **Back up and delete Box** under **Settings → Storage & runners** for an idle, unpinned agent with a managed GitHub clone. Resume a paused Box first. Close terminals, checks and browser sessions. Inspect untracked files for secrets and move ignored files you need elsewhere. The action stops the provider session. Treat the entire Box outside the checkout as disposable. Use one CodeDen server and stop external writers before starting.

CodeDen builds a complete Git bundle including unpushed commits, branches, tags, checkpoint refs and separate trees for the index and working files. It tests a fresh checkout in the Box and compares the files. It writes the bundle under `box-backups/` in the server home and records its SHA-256 and the recovery point in the session log. It reads the backup back and rechecks the source before deletion. A failed check leaves the source in place. After an interrupted deletion the server reconciles the recorded intent without retrying the delete. An ordinary pause or archive never approves the transfer.

The current limit is 64 MiB per compressed bundle. Ignored files, stashes, nested repositories, unsupported refs, shallow clones and unfinished Git operations can block a backup. The bundle covers Git file content. Empty directories, timestamps, other filesystem metadata, Git configuration, provider sessions and credentials, and files outside the checkout are excluded. Bundles can contain sensitive code and history. Protect and back up the server home including its database and bundles together. The latest bundle is kept after restore until superseded by a new save.

Restore from the same panel or send the session a message. The project must still target Upstash Box. CodeDen checks the backup before provisioning, then imports it into a fresh Box without fetching the original repository. The conversation remains in CodeDen. The provider starts a new session, so include the relevant task context and reinstall dependencies as needed. Cloud charges can apply.

## Operating a server

Use persistent storage for the server home, its projects and the local Git object stores. The existing authenticated runner link conveys commands, events and MCP traffic. The server keeps a home runner for local services. Keep endpoints on loopback. Choose Docker or Upstash Box in a GitHub project's settings, or select a required backend for every role. Existing sessions stay assigned. Start a new task for a different backend. Docker needs an accessible engine and permission to build images. Its initial build installs the provider CLIs. Rebuild the image when changing the environment.

Provide secrets to the server process from your service manager. `CODEDEN_RUNNER_CREDENTIALS` is a JSON object mapping provider IDs to a dictionary of explicitly delegated environment variables ending in `API_KEY` or `AUTH_TOKEN`. Use dedicated, revocable credentials for trusted workloads. Only the selected provider dictionary is sent with its session start. The provider and its child processes may access those values. Never bake keys into an image, commit them or paste them into a chat. Local CLI sign-ins are not forwarded.

For Upstash Box, provide `CODEDEN_UPSTASH_BOX_API_KEY` on the server. The experimental backend labels Boxes with an installation identifier, uses a private live exec link and installs the server's published version at boot. Validate the runtime, egress policy, provider authentication, private-repository access, pause and wake on a test account before unattended use. Keep independent provider-side billing limits. The dashboard shows lifetime CPU and compute cost where reported for the Boxes currently labelled for this installation. A missing charge is shown as unavailable. Separately, CodeDen estimates monthly compute from local uptime and an operator-entered hourly rate. It excludes disk, snapshots, network and provider charges. The monthly limit blocks new starts, it never interrupts a running task. Defaults allow four active and twelve retained runners per backend.

A pause keeps storage and can incur ongoing charges. Unreachable or unverified resources are retained. Compare the inventory with the backend after a crash. A normal Docker archive checks the clone for uncommitted or unpushed work and stashes. A normal Box archive retains the disk until external recovery can be verified. Confirm an independent backup before any forced deletion. CodeDen does not prune unrelated worktrees, remote branches, shared caches, cloud snapshots, database history or checkpoint chains as a storage shortcut.
