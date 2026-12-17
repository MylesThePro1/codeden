# Competitive reach: fork audit, slices and decisions

Audit date: 2026-12-16, on commit `271de45a` of this fork. "Equivalence" here means the
capability exists and works in this fork, not that the code is the same. Every claim below was
checked in this worktree (`file:line`) or through the fork's/upstream's issue state; the ranked
feature survey lives in [competitor-features.md](competitor-features.md) and is not repeated.
Nothing in this document was posted upstream, and no account or credential was created.

Summary: of the seven "already shipped" claims in the brief, four are verified in this tree
(goal mode, rewind/queue/steer, image attach, `delegate_task`) and three are still in flight
(forges, remote servers, scoped tokens). Only the last three are treated as gaps, and only one
is built here: the read-only Azure DevOps slice.

## 1. Equivalence audit

| Brief's claim | What this fork has (evidence) | Status |
|---|---|---|
| GitLab #609, BitBucket #697, Gitea #682 agents in flight | No forge code beyond GitHub: `apps/server/src/services/github/` is the only forge service, and a project is `github` or `local` (`packages/contracts/src/entities/project.ts:126-129`). Fork issues [#187](https://github.com/MylesThePro1/codeden/issues/187), [#188](https://github.com/MylesThePro1/codeden/issues/188), [#191](https://github.com/MylesThePro1/codeden/issues/191) are open; upstream #609/#697/#682 are open. | In flight, not landed here |
| #647 remote servers | The desktop app attaches only to a server on the same machine: `http://127.0.0.1:<port>` from the home's lock (`apps/desktop/src/main/connection.ts:36-48`). Fork [#200](https://github.com/MylesThePro1/codeden/issues/200) is open. | In flight |
| #176 scoped tokens | [#176](https://github.com/MylesThePro1/codeden/issues/176) is open. Remote devices sign in with the network password and a 90-day device session (`docs/remote-access.md:81-92`); agents already get role-scoped MCP tokens (`docs/DESIGN.md:46`), but external agents have no scoped token. | In flight |
| #85 goal mode merged | Closed as done. `Session.goal` (`packages/contracts/src/entities/session.ts:183`), the verifier loop (`apps/server/src/services/sessions/goal-loop.ts`), docs in `docs/DESIGN.md`. | Verified |
| #87 rewind/queue/steer merged | Closed as done. In-place rewind (`apps/server/src/services/sessions/rewind.ts:31`), the queued-message outbox (`apps/server/src/services/sessions/outbox.ts`), steering a running turn (`packages/contracts/src/workbench.ts:62-64`, `session.steer` in `packages/contracts/src/runner/commands.ts:251`). | Verified |
| Image attach (#119/#235/#236) | Pasted and dropped images become composer attachments (`apps/web/src/components/composer/composer-box.tsx:155`, `attachments.tsx:56`), and the clipboard read path is capability-gated (`apps/web/src/lib/platform.ts:89`). All three PRs are merged in the fork. | Verified |
| `delegate_task` | The agent tool (`apps/server/src/mcp/tools/delegate-task.ts:13`) and its service (`apps/server/src/services/delegate/delegate-service.ts:72`), with grouped results, schema checks and stall signals. | Verified |

Already covered elsewhere, not gaps: Docker/Upstash runners ([remote-runners.md](remote-runners.md)),
the phone/tablet UI over network access ([remote-access.md](remote-access.md)), and the factory
loop ([software-factory.md](software-factory.md)).

## 2. Forges: Azure DevOps

### Where it stands

GitHub is the only forge wired into the product today (`docs/DESIGN.md:547`), and the project
model has no other kind. The issue-tracker seam is being designed in
[#180](https://github.com/MylesThePro1/codeden/issues/180) (upstream #720), with
[#217](https://github.com/MylesThePro1/codeden/issues/217) evaluating upstream #699. Its design:
one `IssueTracker` port per tracker with capability flags, a `TrackerRegistry`, a shared
`TrackerSync` turning changes into the same `issue.*` events, PRs/checks/reviews staying
GitHub-specific, and an additive migration (`github_issues` → `tracker_issues`, a nullable
`projects.tracker`). That seam is not in this worktree (`rg IssueTracker` finds nothing), so
this slice deliberately does not change the project kind.

### The slice built here (read-only)

- **Detection** (`packages/contracts/src/forges.ts`, wired into
  `apps/server/src/services/projects/detect.ts`): `dev.azure.com`, legacy
  `*.visualstudio.com`, Azure DevOps Server (on-prem, including `/tfs/<collection>`), and
  `ssh.dev.azure.com:v3/...`. `ProjectDetection.forge` reports it without reclassifying the
  project.
- **Auth**: a PAT in the OS keychain under `azure.token` through the existing secrets API
  (`packages/contracts/src/api.ts`, `apps/server/src/services/forges/azure/auth.ts`). It is read
  per request and sent only as an HTTP Basic header. It never appears in a URL, file, event,
  log or response; tests check the URL and the header.
- **Client** (`apps/server/src/services/forges/azure/client.ts`): REST with `api-version=7.1`,
  project-scoped (`_apis/git`, `_apis/build`) and collection-scoped (`_apis/wit`) URLs, so
  cloud and on-prem share one code path. A sign-in page (203/HTML), 401 or 403 becomes
  `azure_not_connected` and forgets the cached PAT; 429/503 becomes `azure_rate_limited` from
  `Retry-After`.
- **Read path** (`service.ts`, `rows.ts`): repositories, pull requests with builds rolled up
  as checks, work items as issues, and a builds summary, returned in the existing
  `GithubPr`/`GithubIssue`/`GithubChecksSummary` shapes so the seam can adopt them.
- **Routes**: `GET /api/forges/azure/status`, `/projects/:id` (detected remote),
  `/projects/:id/repositories`, `/pull-requests`, `/work-items`, `/builds`
  (`apps/server/src/routes/forges.ts`).
- **Tests**: `packages/contracts/test/forges.test.ts` (URL forms, credentials stripped,
  round-trips) and `apps/server/test/azure-devops.test.ts` (fake Azure fixtures: PAT header
  and URL, not-connected before and after a 401, rate limit, PR/build/issue mapping, on-prem URL
  building).

### Named capability gaps (Phase 2, [#265](https://github.com/MylesThePro1/codeden/issues/265))

- No background sync or database projection: reads are live per request and are gone on restart.
- No UI: a project with only an Azure remote still looks local-only; the routes have no web views.
- No write paths: PR create/comment/merge, work-item create/label, evidence attach.
- No PR files/diff, review threads, or closing links; PR commits and linked issues are empty,
  work-item bodies stay raw HTML and their comment count is 0 (the revision is not a count).
- No proactive rate-limit pacing (GitHub has `pacing.ts`); Azure failures surface per request.
- Project kind stays `local` until the seam lands; the factory and PR feedback stay GitHub-only.

Other forges stay with their in-flight sessions (#187/#188/#191). This slice adds one Azure
adapter; it does not re-implement GitLab, Bitbucket or Gitea.

## 3. SSH tunnelling and headless

**Headless already works; there is no cheap gap to close.**

- `codeden serve` is a foreground server with no browser and no sign-in URL in the logs
  (`apps/cli/src/args.ts:10`; service mode in `apps/cli/src/commands.ts:56`, `146`, `155`).
- `--no-open` exists for the default command too (`args.ts:39`, `commands.ts:83`, `155`), and
  `status`, `stop`, `password` and `network` run without the UI (`apps/cli/src/commands.ts:47-67`).
- The phone/tablet UI over LAN or VPN is documented (`docs/remote-access.md:24-50`), with HTTPS
  through Tailscale Serve for notifications and dictation (`:62-75`) and signed-in device
  management (`:81-92`).

**SSH path (documented, not daemonised).** The user's own SSH client forwards the loopback port:
`ssh -L 4317:127.0.0.1:4317 me@host`, then open `http://127.0.0.1:4317`. That is the same stance
as #176: CodeDen ships endpoint and configuration guidance, no tunnel daemon and no relay.
[remote-access.md](remote-access.md) now has the recipe.

**Real gap: a runner on an SSH-reachable machine.** `RunnerBackendId` has no `ssh`
(`packages/contracts/src/runners.ts:20`); the exec link exists
(`docs/remote-runners.md:193`) and an SSH exec link is the recommended first transport for
machines the server can't exec into (`:232`). Tracked in
[#276](https://github.com/MylesThePro1/codeden/issues/276), with the desktop app opening a
remote server URL (#200/#647) as its UI follow-up.

## 4. Thread lifecycle and composer

| Item | Status | Evidence / slice |
|---|---|---|
| Pin, snooze | **Gap** | Projects pin (`packages/contracts/src/entities/project.ts:92`, `project-menu.tsx:33`); a session's only snooze is the provider-limit one (`session.ts:136`). Planned in [#266](https://github.com/MylesThePro1/codeden/issues/266), with a session projection, one migration and the sidebar menu. |
| Side chats | **Gap** | No side-chat concept (`rg -i "side.?chat"` finds nothing). The thread model has `parentThreadId` (`apps/server/src/db/schema-core.ts:173-180`), so a child thread is the natural shape. Planned; no slice yet. |
| `@thread`, model, `#` PR mentions | **Partial** | `@thread <query>` attaches another session and `@` mentions files (`apps/web/src/components/composer/trigger.ts:18-33`, `use-suggestions.ts:58-76`). Models come from the provider's `/` command list, not a dedicated trigger; `#` (PR/issue) mentions do not exist. |
| Stash | **Gap** | No CodeDen stash UI; `git stash` is a shell action. Archive checks count stashes before deleting a sandbox (`docs/remote-runners.md:141`). |
| Inline review comments | **Exists** | Hover/drag a line, comment, send them to the agent as one message (`docs/workbench.md:69-72`, `apps/web/src/components/workbench/diff-review.tsx`). |
| Branch compare / commits view | **Partial** | Compare with another session exists (`docs/workbench.md:61`, `diff-compare.tsx`); the git bar shows branch, ahead/behind and uncommitted count (`git-bar.tsx:36-37`), but there is no commit log view. |
| File editor / tree | **Exists** | The workbench file tree and editor (`docs/workbench.md`, `apps/server/src/routes/session-files.ts`). |
| Image paste | **Exists** | `composer-box.tsx:155` (paste), `attachments.tsx:56` (read into attachments), `platform.ts:89` (clipboard images where the browser allows it). Nothing to build. |
| Push-hook prompts | **Gap** | `git.push` runs the user's hooks (`apps/runner/src/git/ops.ts:149-159`); there is no way to answer a hook's prompt, and agents run with `CI=true`. A hook that asks can hang the push until its timeout. Documented, not changed: hooks are the user's configuration. |
| Provider usage limits, pooled | **Partial** | Each provider's windows are shown as it reports them (`docs/usage-and-costs.md:56-58`), and a session's limited state is its own (`session.ts:124`). There is no one pooled, all-provider view. Planned. |
| Per-provider accounts / env instances | **Gap** | Sessions don't share provider state (`docs/agent-execution.md:72`), but there is no way to run two accounts of one provider side by side. Planned. |
| Stacked PRs | **Partial** | The factory understands merges stacked on an unverified main (`apps/server/src/services/factory/progress.ts:172-182`); there is no stacked-PR authoring or navigation in the UI. Planned. |

Priority for the next slice: pin/snooze (contained in the sidebar and the session projection),
then `#` PR mentions if the composer work is cheap, then stacked PRs (needs a data model). The
web-ux session owns the thread view; none of this touches it.

## 5. Decisions

### 5.1 Native mobile apps

- **What works now:** the web UI installs to the home screen as a PWA on both platforms
  (`docs/remote-access.md:36-41`). Over plain `http` a phone gets no push notifications and no
  microphone (`:52-60`); Tailscale Serve's HTTPS unlocks both (`:62-64`).
- **Option A, PWA improvements (recommended now):** keep one UI, add nothing native. Cheapest,
  no store, no signing, no account. Its ceiling is push notifications when the app is closed
  and a real app icon/share integration.
- **Option B, Expo/React Native shell:** a thin native shell around the same web UI, plus
  native push and secure storage for a scoped token. It depends on #176: a phone must hold a
  scoped agent token, never the install token. Cross-ref the iOS session for iOS specifics.
- **Option C, a native rewrite:** rejected for now; it forks the UI and the maintenance.

App-store realities (for Option B): Apple review and privacy labels, code signing and
provisioning, APNs/FCM credentials, and a paid developer account. This fork creates no account
and submits nothing without the owner.

**Decision:** A now; B only when push notifications are the deciding need and #176 is merged.
Revisit trigger: the owner wants closed-app notifications or an app-store icon, or #176 lands.

### 5.2 Hosted relay / cloud execution

**Wontfix by design.** CodeDen is local-first (DESIGN §1), the #176 stance is no hosted relay or
infrastructure, and the remote-runners design rejects a relay both sides dial
(`docs/remote-runners.md:232`, option c). What exists instead:

- the user's own VPN or Tailscale for the UI (`docs/remote-access.md:43-50`), or an `ssh -L`
  tunnel (§3 above);
- Docker or Upstash Box runners for execution off the laptop (`docs/remote-runners.md`), with
  the server still yours;
- the desktop app and the CLI on the user's own computer (agent-on-PC).

Revisit trigger: the owner explicitly reverses §1 or asks for a hosted CodeDen service; or a
phone-only workflow (no reachable computer) becomes a requirement. Until then, no relay code,
no hosted endpoint, no cloud account.

### 5.3 Messaging integrations

Discord/Slack/Telegram for notices and approvals is **planned and blocked on #176**, tracked in
[#272](https://github.com/MylesThePro1/codeden/issues/272). A bot must hold a scoped token
(not the install token), and the owner creates the bot in their own workspace: this fork creates
no accounts and ships no bot. The smallest read-only slice (one outbound webhook posting existing
notice text) needs no token and is one-way; the buttons are where the value is, so it waits for
#176 unless the owner asks for the webhook first.

### 5.4 Diagnostics

`codeden doctor` already checks the installation and prints the fix for each problem
(`docs/troubleshooting.md:3-31`, `apps/cli/src/doctor.ts`). Diagnostics for skills, hooks, MCP
servers and setup belong to the extensibility session; this document cross-refs it rather than
adding a second diagnostics surface.

## 6. Named gaps at a glance

| Gap | Issue | Blocked by |
|---|---|---|
| Azure DevOps projection, UI, writes, PR files/reviews | [#265](https://github.com/MylesThePro1/codeden/issues/265) | tracker seam (#180/#217) for a first-class project |
| Session pin/snooze | [#266](https://github.com/MylesThePro1/codeden/issues/266) | none |
| Messaging bridge | [#272](https://github.com/MylesThePro1/codeden/issues/272) | #176 scoped tokens |
| SSH runner transport, remote server in desktop | [#276](https://github.com/MylesThePro1/codeden/issues/276) | none for `ssh`; #200/#647 for the desktop UI |
| GitLab, Bitbucket, Gitea | #187, #188, #191 | their sessions and the seam |
| Native mobile shell | this document §5.1 | #176, owner's app-store decision |
| Hosted relay | this document §5.2 | wontfix by design |
| Side chats, stash view, `#` mentions, pooled limits, multi-account providers, stacked PRs | this document §4 | planned; no issue yet |

No upstream issue, PR or comment was posted from this work.
