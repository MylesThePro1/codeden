# Competitive reach: fork audit, slices and decisions

Audit date: 2026-12-16, on commit `271de45a` of this fork. "Equivalence" here means the
capability exists and works in this fork, not that the code is the same. Every claim below was
checked in this worktree (`file:line`) or through the fork's/upstream's issue state; the ranked
feature survey lives in [competitor-features.md](competitor-features.md) and is not repeated.
Nothing in this document was posted upstream, and no account or credential was created.

Summary: of the seven "already shipped" claims in the brief, four are verified in this tree
(goal mode, rewind/queue/steer, image attach, `delegate_task`). Remote servers landed on main
while this branch was open, so two claims remain in flight (forges, scoped tokens) and only
those are treated as gaps. One is built here: the read-only Azure DevOps slice.

## 1. Equivalence audit

| Brief's claim | What this fork has (evidence) | Status |
|---|---|---|
| GitLab #609, BitBucket #697, Gitea #682 agents in flight | No forge code beyond GitHub: `apps/server/src/services/github/` is the only forge service, and a project is `github` or `local` (`packages/contracts/src/entities/project.ts:126-129`). Fork issues [#187](https://github.com/MylesThePro1/codeden/issues/187), [#188](https://github.com/MylesThePro1/codeden/issues/188), [#191](https://github.com/MylesThePro1/codeden/issues/191) are open; upstream #609/#697/#682 are open. | In flight, not landed here |
| #647 remote servers | Landed on main while this branch was open: the desktop app saves other CodeDen servers (`apps/desktop/src/main/remote-servers.ts`, `remote-windows.ts`, `remote-health.ts`), with tokens in the OS keychain, never in the saved file or a log. The old same-machine-only path is `connection.ts:36-48`. | Verified (was in flight) |
| #176 scoped tokens | [#176](https://github.com/MylesThePro1/codeden/issues/176) is open. Remote devices sign in with the network password and a 90-day device session (`docs/remote-access.md:107-111`); agents already get role-scoped MCP tokens (`docs/DESIGN.md:46`), but external agents have no scoped token. | In flight |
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
  through Tailscale Serve for notifications and dictation (`:92-105`) and signed-in device
  management (`:107-109`).

**SSH path (documented, not daemonised).** The user's own SSH client forwards the loopback port:
`ssh -L 4317:127.0.0.1:4317 me@host`, then open `http://127.0.0.1:4317`. That is the same stance
as #176: CodeDen ships endpoint and configuration guidance, no tunnel daemon and no relay.
[remote-access.md](remote-access.md) now has the recipe.

**Real gap: a runner on an SSH-reachable machine.** `RunnerBackendId` has no `ssh`
(`packages/contracts/src/runners.ts:20`); the exec link exists
(`docs/remote-runners.md:193`) and an SSH exec link is the recommended first transport for
machines the server can't exec into (`:232`). Tracked in
[#276](https://github.com/MylesThePro1/codeden/issues/276). Desktop remote-server access
(#200/#647) landed on main separately, so only the runner transport is left here.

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
  microphone (`:82-90`); Tailscale Serve's HTTPS unlocks both (`:92-94`).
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
| SSH runner transport | [#276](https://github.com/MylesThePro1/codeden/issues/276) | none |
| GitLab, Bitbucket, Gitea | #187, #188, #191 | their sessions and the seam |
| Native mobile shell | this document §5.1 | #176, owner's app-store decision |
| Hosted relay | this document §5.2 | wontfix by design |
| Side chats, stash view, `#` mentions, pooled limits, multi-account providers, stacked PRs | this document §4 | planned; no issue yet |

The DX/UX deep-dive items (hunk review, per-tool permissions, follow mode, profiles, watch
mode, `/init`, local-model detection) and its P3 decision rows are in §7. Connections are
mapped in §8, and config depth, onboarding and feedback-loop surfaces in §9.

No upstream issue, PR or comment was posted from this work.

## 7. DX/UX deep-dive (owner brief part 2)

Same method as §1: the fork column is checked in this worktree, and the reference column was
verified from the product's own docs on 2026-12-16 for every load-bearing row (Zed, OpenCode,
Aider, Claude Code, Devin, Cursor, Cline). Kilo Code was not load-bearing for any row, so its
claims were not used. "Cheap" below means one service and one view, no new provider capability.

### P0

| Item | Fork today | Reference (primary source) | Delta and next step |
|---|---|---|---|
| Per-hunk accept/reject | The diff viewer parses hunks (`apps/web/src/lib/diff-review.ts:62-84`, `diff-line-picker.ts`) and has line comments and file-level restore from checkpoints/rewind (`docs/workbench.md:69-72`, `apps/server/src/services/sessions/rewind.ts:31`). There is no accept/reject of one hunk. | Zed's Agent Panel reviews edits in a multi-buffer diff and accepts or rejects individual hunks (or the batch); `agent.single_file_review` shows the same controls per file (https://zed.dev/docs/ai/agent-panel). | Real gap, not cheap: the patch is parsed in the web app and restore is file-level, so a hunk apply needs a server-side "apply these hunks" operation plus per-hunk review state. Planned; no issue yet. |
| Per-tool permissions | Autonomy levels plus a risk classifier with tool and command rules (`packages/providers/src/policy/risk.ts`, `targets.ts`, `assessment.ts`), remembered approvals, and each agent's own allow-list (`agent-permissions.ts`). No user-facing per-tool allow/deny/confirm matrix, and `UpdateSessionRequest` has no permission patch. | OpenCode: ordered `allow`/`ask`/`deny` rules per tool, with resource patterns such as bash command globs (https://opencode.ai/docs/permissions/). Zed: tool permissions allow/deny/confirm (https://zed.dev/docs/ai/tools). | The classifier is arguably stricter than a per-tool matrix, but the owner cannot configure it per tool. Medium slice (settings + approval pipeline); planned. |
| Project rules files | Memory loads `AGENTS.md`, `CLAUDE.md`, `.claude/rules/` and Codex's `AGENTS.md` (`docs/agent-config.md:13-14`, `apps/server/src/services/agent-config/discovery.ts:154`). `.cursor/rules` and `.clinerules` are not in the catalog. | Cursor: `.cursor/rules/*.mdc` (https://cursor.com/docs/rules). Cline: `.clinerules/`, `.cline/rules/`, `.cursorrules`, `AGENTS.md` (https://docs.cline.bot/customization/cline-rules). | Documented in `docs/agent-config.md` ("Rules files from other tools"): CodeDen does not read, show or edit other tools' rule files; a provider CLI that reads them itself still applies them. No code slice. |

### P1

| Item | Fork today | Delta |
|---|---|---|
| Follow mode | No "follow the agent's file" in the editor or diff panel. | Zed jumps the editor to each file the agent touches (https://zed.dev/docs/ai/agent-panel). Planned; touches the workbench/thread view (web-ux session's files), so coordinate first. |
| Agent profiles | No profile object for CodeDen agents. Native provider profiles exist in config files (e.g. Codex `[profiles.fast]`), but tool/MCP availability is per session/provider, not per named profile. | Planned; ties to "providers off" and MCP presets. Needs a contracts entity and a projection. |
| Slash commands, custom commands | Exists through the provider: Claude `.claude/commands/**/*.md` (user and project) and OpenCode `.opencode/commands/` are listed, with the provider expanding named arguments such as `$ARGUMENTS`/`$N` (`apps/server/src/services/agent-config/slash-commands.ts:19-63`, `docs/DESIGN.md:891`; Claude docs https://code.claude.com/docs/en/commands). CodeDen's own actions (goal, plan, review) are composer controls, not slash commands. | Partial: no CodeDen-side command registry with named args. Low value while every provider already has one; documented, no slice. |
| `@` file/agent references | `@` files and `@thread` sessions exist (`apps/web/src/components/composer/trigger.ts:18-33`); there is no `@agent` and no `@model` (models come from the `/` command list). | Partial; `@agent` would need a session/delegate target. Planned with profiles. |
| Image paste | Exists: paste is read in the composer (`composer-box.tsx:155`) and clipboard images are capability-gated (`platform.ts:89`). | None. |
| File browser, changed files, search index | File tree and editor exist (`docs/workbench.md`), changed files are in the diff panel, and transcript search is FTS5. There is no code-symbol index (the competitor survey defers a repo map, §4 there). | Partial; no gap worth a slice now. |
| Inline review comments | Exists (`docs/workbench.md:69-72`). | None. |
| Mid-thread model switching | Exists between turns: the model picker writes `Session.model/effort/speed` and the runner applies them before the next turn (`apps/server/src/services/sessions/reconfigure.ts:68-104`). A running turn keeps its model (deliberate). | Equivalent for the supported case. |
| Branch compare / commits view | Compare with another session exists; the git bar shows branch, ahead/behind and uncommitted count (`git-bar.tsx:36-37`). There is no commit log view. | P2; the compare half is done. |
| `/init` AGENTS.md generator | No CodeDen-side `/init`. A Claude session may see Claude's own `/init` through the provider's reported command list, but that is one provider. | Cheap candidate: read the repo, draft `AGENTS.md`, show a diff before writing (the agent-config editors already do diff-before-save). Planned. |
| Watch mode | No file watcher on a session worktree. The runner has none; only automation sources and browser screencast watch anything. | Aider's `--watch-files` reacts to `AI!` comments in watched files (https://aider.chat/docs/usage/watch.html). P2: if built, it must be opt-in, debounced and capped (one watcher per watched session, no recursive node_modules), and it would run in the runner next to the worktree. Design first. |

### Distribution

| Item | Fork today | Disposition |
|---|---|---|
| Linear/Jira ticket assignment | No tracker code beyond GitHub. The `IssueTracker` design (#180/#720) has `setLabels`, `setStatus`, `link` and capability flags that map onto Jira/Linear; #217 is the #699 evaluation. | Document the mapping only; no new tracker in this fork. The Azure slice is a code-host read path, not a tracker adapter. |
| Perforce hosting | No support (`rg -i perforce` finds nothing). | Docs row only: CodeDen works with git; Perforce would need a workspace provider, not a remote parser. Not planned. |
| CLI/headless full mode | `codeden serve` and `--no-open` exist (§3). | Covered. |
| Local models (Ollama, LM Studio, llama.cpp) | Reachable through OpenCode's provider config (provider ids with slashes are handled, `packages/providers/src/opencode/config.ts:69`); CodeDen has no Ollama/LM Studio detection or setup of its own. Provider/model routers landed on main (#290); they route to configured endpoints, they don't detect a local runtime. | Partial: equivalence through OpenCode config; detection/setup gap documented. Don't build a second provider registry here. |
| Messaging | See §5.3 (#272). | Planned, blocked on #176. |

### P3 decision rows (no work)

- **Oncall/incident mode:** deferred. Automations, schedules, the inbox and the Control page cover the pieces; an incident-rotation product (paging, escalation) is out of scope for a local-first harness.
- **`/handoff` local → cloud:** partially exists as a workspace move to Upstash Box (`docs/workspace-lifecycle.md:26`): the workspace is backed up and restored, but the provider session restarts. No `/handoff` command; deferred, and the Box path is the documented answer.
- **Devin Bots persistent agents:** deferred. CodeDen's persistent agents are the orchestrator and PMs (long-lived sessions), and the factory leads work; there is no separate "bot" entity (https://docs.devin.ai/work-with-devin/bots).
- **DeepWiki:** deferred. CodeDen has the Memory tree, docs and transcript search but no automatically generated repository wiki (https://docs.devin.ai/work-with-devin/deepwiki). If wanted, it is a factory/agent task, not a new index.

### Sources checked

- Zed Agent Panel and tool permissions: https://zed.dev/docs/ai/agent-panel, https://zed.dev/docs/ai/tools
- OpenCode permissions: https://opencode.ai/docs/permissions/
- Aider watch mode: https://aider.chat/docs/usage/watch.html
- Claude Code commands and skills: https://code.claude.com/docs/en/commands, https://code.claude.com/docs/en/skills
- Cursor rules: https://cursor.com/docs/rules
- Cline rules: https://docs.cline.bot/customization/cline-rules
- Devin Bots and DeepWiki: https://docs.devin.ai/work-with-devin/bots, https://docs.devin.ai/work-with-devin/deepwiki

## 8. Connections

Every way CodeDen reaches (or is reached by) another system, adapted from the owner brief's
connection map (§17), with the status of each edge in this fork. The classifications:

- **CLI-detection**: a bounded presence probe (`--version`) plus the agent running the CLI in
  its terminal, whose commands go through the existing approval classifier. No SDK is bundled
  and no account is automated.
- **MCP preset**: an MCP server entry the user can add from a preset catalog. The catalog and
  its mechanics belong to the ide-mcp session; this document only classifies what fits.
- **Docs-only**: a row explaining the path (the user's own CLI, tunnel or account) with no
  CodeDen code.

No row below creates an account, stores a credential in plaintext, or bundles a vendor SDK.

```mermaid
flowchart LR
  Browser["Browser or phone (PWA)"] -- "LAN, VPN, Tailscale, ssh -L" --> Server
  Desktop["Desktop app"] -- "same machine (remote: #200)" --> Server
  Ext["External agent"] -. "#176 scoped token" .-> Server
  Chat["Chat bot"] -. "#272" .-> Server
  Server <--> Runner["Runner (home or sandbox)"]
  Runner <--> Providers["Agent providers"]
  Providers <--> Models["Local models"]
  Server <--> Forges["Code hosts"]
  Server <--> Trackers["Trackers"]
  Server <--> CI["CI systems"]
  Providers <--> Ops["Cloud, DB, observability"]
```

| Edge | Status | Evidence |
|---|---|---|
| Browser/phone → server | **Exists** over LAN/VPN, Tailscale Serve HTTPS, or `ssh -L` | `docs/remote-access.md:24-105`; §3 above |
| Desktop → server | **Exists**: same machine, or a saved remote server with its token in the keychain | `apps/desktop/src/main/remote-servers.ts`; `connection.ts:36-48` for the local attach |
| External agent → server | **Gap**: password device sessions exist, scoped agent tokens don't | #176; `docs/remote-access.md:107-111` |
| Chat bot → server | **Gap** | #272; §5.3 |
| Server ↔ runner | **Exists** for loopback, Docker exec and Upstash Box; SSH missing | `docs/remote-runners.md:193`; #276 |
| Runner ↔ provider | **Exists** | `packages/providers` |
| Provider ↔ local models | **Partial** through OpenCode's provider config, now with routers (#290) | §7 distribution |
| Server ↔ code hosts | **Partial**: GitHub full, Azure read-only, others in flight | §2; #187/#188/#191 |
| Server ↔ trackers | **Partial**: GitHub Issues only; seam in flight | #180/#217/#720 |
| Server ↔ CI | **Partial**: GitHub Actions checks read by the factory loop | `docs/software-factory.md`; `apps/server/src/services/github/sync.ts` |
| Provider ↔ cloud/DB/observability | **Docs-only / MCP preset**: the user's CLIs and servers | the tables below |

### Trackers beyond Linear/Jira

All through the `IssueTracker` seam (#180/#720), docs-level until it lands: its migration
renames `github_issues` to `tracker_issues` and adds a nullable `projects.tracker`; an adapter
declares capability flags, and the UI/factory read flags rather than tracker names.

| Tracker | Seam category | Mapping notes |
|---|---|---|
| Asana | Issue tracker with projects and sections | Tasks are issues, sections are phases, tags are labels, comments exist; no native PR linking (a task can hold a PR URL). |
| Notion | Issue tracker over a database | Pages in a database are issues, properties are labels/status; comments exist but are weak; no phases or native PR linking. |
| Trello | Issue tracker with lists | Cards are issues, lists are status/phases, labels and comments exist; no PR linking. |

None is implemented in this fork. The seam's contract suite decides what each adapter must
support once slice 1 lands.

### CI/CD connections

GitHub Actions is the only CI the factory reads, through the same PR checks projection it
already uses (`apps/server/src/services/github/sync.ts`); agents also run `gh run view
--log-failed` when a check fails (`docs/github.md:62`). Triggering is the agent's `gh` (or a
workflow dispatch through the terminal), with approval.

| CI | Trigger | Read logs | Diagnose / auto-fix | Classification |
|---|---|---|---|---|
| GitHub Actions | `gh workflow run`, push (factory raises PRs) | Checks projection + `gh run view` | Factory checks loop (exists) | **Built** for read/diagnose; trigger via CLI |
| GitLab CI | `glab`, push | `glab ci`, job traces | Agent reads the log; no auto-fix rail | **MCP preset / docs-only** |
| CircleCI | `circleci`, push | CLI/API logs | Agent; no auto-fix rail | **MCP preset / docs-only** |
| Jenkins | `jenkins-cli`, API | Console log | Agent; no auto-fix rail | **MCP preset / docs-only** |
| Buildkite | `buildkite-agent`, API | Job log | Agent; no auto-fix rail | **MCP preset / docs-only** |
| Travis | `travis`, API | Job log | Agent; no auto-fix rail | **MCP preset / docs-only** |

The auto-fix loop stays where the factory rails already are (GitHub PRs); other CIs get
diagnosis by the agent, never a new merge/auto-fix rail in this fork.

### Cloud, database and observability

For every row: the agent can run the vendor's CLI in its terminal today (approval-classified),
but CodeDen probes none of them at setup or in `doctor`, and no vendor SDK is bundled. A row is
**CLI-detection candidate** when a bounded `--version` probe is cheap and useful; **MCP preset**
when the read path is better as a server (ide-mcp owns the catalog); **docs-only** otherwise.

| Group | Row | Classification |
|---|---|---|
| Cloud/infra | AWS (`aws`) | CLI-detection candidate; commands via approval |
| | GCP (`gcloud`) | CLI-detection candidate |
| | Azure (`az`) | CLI-detection candidate (the forge PAT is separate, §2) |
| | Vercel (`vercel`) | CLI-detection candidate |
| | Netlify (`netlify`) | CLI-detection candidate |
| | Cloudflare (`wrangler`) | CLI-detection candidate |
| | Railway, Render, Fly (`flyctl`), Heroku | CLI-detection candidate |
| | Docker | **Built**: the Docker sandbox backend detects it (`docs/remote-runners.md` §5.2) |
| | Kubernetes (`kubectl`) | CLI-detection candidate; context switching is risky, approval stays |
| | Terraform | CLI-detection candidate; plan/apply is a high-risk command, approval stays |
| Database | SQLite | **Built** as a workspace file; no connection needed |
| | Postgres, MySQL, Mongo, Redis | MCP preset preferred (read-only introspection); else the client CLI via terminal |
| | Supabase, Neon | MCP preset or their CLI |
| | BigQuery | CLI (`bq`/`gcloud`) or MCP preset |
| | Elasticsearch | MCP preset or `curl`/CLI |
| Observability | Sentry, Datadog, Grafana, New Relic, Honeycomb | MCP preset where an official server exists; else docs-only |
| | PagerDuty, LaunchDarkly | MCP preset or docs-only |
| | OpenTelemetry | Docs-only: an exporter setting for the user's app, not a CodeDen connection |

Credentials for any of these follow the existing rule: the user's own login or an OS keychain
secret, never a plaintext file or a transcript.

### Messaging additions

| Channel | Disposition |
|---|---|
| Microsoft Teams | Same design as Slack/Discord/Telegram (#272): webhook or bot, scoped token from #176 for approvals; no account created here. |
| iMessage | **External/manual, not planned.** Apple ships no bot API; a Mac can drive Messages with AppleScript, which needs a signed-in Mac, automation permission and a fragile UI, and it would run messages as the user. Point people at a webhook, email or push service instead. (Devin's bots are a hosted product with their own messaging surfaces; CodeDen has no bot entity, §7 P3.) |
| Email ticket triage | **Gap, docs-only for now.** CodeDen sends no email and reads no mailbox (`mailto` links and git identity are the only email today). Triage would need an inbound mailbox (IMAP or a provider webhook) and credentials in the keychain; an MCP email server (ide-mcp) is the lighter path. |
| Push notifications | **Partial.** Desktop native notifications exist; the web UI has opt-in browser notifications while the page is open (`docs/orchestration.md:171`) but no service worker or push subscription. A PWA could add web push over HTTPS without #176; a native shell needs a scoped token (#176) and is the mobile decision in §5.1. No push service ships in this fork. |

### Perforce

**Enterprise docs row: unavailable, planned only.** Perforce (Helix Core) is a
centralized VCS driven by `p4`, not a REST forge, so it doesn't fit `ForgeRemote` (a remote URL
parser) or the issue-tracker seam. Supporting it would mean a workspace provider that maps
`p4` workspaces, syncs and shelved changes onto sessions and checkpoints, and it has no public
API surface like GitHub's. Not built, not scheduled; teams on Perforce should keep CodeDen on a
git mirror or a git-backed project.

## 9. Config depth, onboarding and feedback loops (owner brief part 3)

Equivalence first: what the fork already does is listed before any gap. Nothing here is
implemented in this PR; the rows say what exists, what is a design row and which session owns
the missing mechanics.

### Rules and configuration depth

| Item | Fork today | Disposition |
|---|---|---|
| `AGENTS.md` support per agent | Memory marks `AGENTS.md` **All agents** (`docs/agent-config.md:17`), and Codex reads it natively; the catalog shows and edits it for Claude and Codex (`apps/server/src/services/agent-config/catalog.ts:45-59`). Each provider CLI decides how it loads it (Claude through an import or where no `CLAUDE.md` applies). | **Partial.** One shared file, no per-agent override matrix. |
| Per-directory hierarchical `AGENTS.md` | Nested `AGENTS.md`/`CLAUDE.md` files are discovered (`apps/server/src/services/agent-config/discovery.ts:154`, `docs/agent-config.md:14`). | **Exists.** |
| Inheritance (global → project → directory) and precedence | All memory files are loaded together; the provider defines precedence. CodeDen documents the order (`docs/agent-config.md`, "Rules files from other tools"). | **Partial.** Documented, not enforced by CodeDen. |
| Rule-conflict detection | None. The only conflicts are editing ones (a file changed since it was loaded, `apps/server/src/services/agent-config/files.ts:117`); two rule files saying opposite things are not checked. | **Gap / design row.** A conflict view would compare loaded rules per provider, which needs the provider's own parse rules; not cheap. |
| Per-agent overrides | None. A profile with its own rules/MCP/tools does not exist (ties the agent-profiles row in §7). | **Gap.** Needs the profiles entity first. |
| Rule templates for project types | None. Starter checks and project templates are the starter-checks work (#103/#237); this audit only records the dependency. | **Design row**, coordinate #103/#237. |
| Rule versioning | The rules are files in the repository, so git is the version history. CodeDen keeps no separate copy. | **Exists (row).** |
| Rule testing via evals | No eval harness for rules in this fork. | **Cross-ref extensibility session**, no build here. |

### Onboarding and UX

| Item | Fork today | Disposition |
|---|---|---|
| `/init` generator | No CodeDen-side `/init`; a provider's own `/init` may appear when it reports the command. | **Gap**, cheap candidate (§7 P1). |
| Setup wizard | Exists: three steps, "Check your tools", "Voice & notifications", "First project" (`apps/web/src/routes/setup.tsx:21`), backed by the setup checks. | **Exists.** |
| Template projects | None: adding a project starts from a folder or a clone (`apps/server/src/services/projects/project-service.ts:117`), with no template gallery. | **Design row.** |
| Guided first tasks | None: setup ends at the first project, with no checklist of tasks inside it. | **Design row.** |
| In-app searchable docs | None: the docs are Markdown in the repository; the UI has no docs viewer or search. Command palette entries are actions, not documentation. | **Gap.** |
| Command palette and keyboard shortcuts | Exists: `mod+k` palette (`apps/web/src/components/shell/command-palette.tsx`), 22 shortcuts grouped General/Navigation/Panels/Composer (`apps/web/src/lib/shortcuts.ts:34-56`), `?` opens the list. | **Exists.** Audit finds no missing core action; the gap is documentation (above). |
| Notification center and activity feed | The Inbox is the notification center (`docs/orchestration.md:171`), with toasts, opt-in browser notifications and desktop notifications. `/api/activity` is a status read-model for the desktop app (`apps/server/src/routes/api.ts:81`, `ActivitySummary` in `packages/contracts/src/desktop.ts:19`), not a user-facing feed. | **Partial, status surfaces only.** The diagnostics read-model belongs to the extensibility session; do not duplicate it. |
| Multi-window | The web UI is multi-tab/window by nature; the desktop app owns one window (`apps/desktop/src/main/window.ts:43`). | **Equivalence for web; partial for desktop.** |

### Feedback loops (UX surface)

| Item | Fork today | Disposition |
|---|---|---|
| Correction capture | No product surface for "that answer was wrong, here is the correction". The only correction loop is `delegate_task`'s schema-correction turn (`apps/server/src/services/delegate/delegate-text.ts:60`). | **Design row** on the extensibility session's memory/feedback data; no separate data model here. |
| Session replay / annotation UI | No replay or annotation. The transcript is searchable and checkpoints restore code, but there is no timeline replay or comment-on-turn surface. | **Design row**, same ownership. |

No new issue was filed for these: the design rows depend on the extensibility session's data model and on #103/#237 for templates, so they are recorded here as cross-refs rather than as parallel work.

