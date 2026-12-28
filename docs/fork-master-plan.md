# Fork master plan: everything mapped

Owner: the SubQ fork. Maintained by the `fork-master-plan` session
(`d7f6d190`). Living document: every source gets a brief, a doc, a session and
a completeness count, and nothing is assumed to be covered just because a
heading exists.

## What this is

One map of every source the fork's agents must handle, so no session starts
cold and no area is missed because it was never written down. A source is
"mapped" when its groups are enumerated, its rows are anchored (a GitHub
repository, a fork issue or a path in this fork) and every row is either
verified or explicitly unverified with a reason.

## Method

1. **Enumerate**: list the source's groups and every item named in the
   owner's brief.
2. **Anchor**: record the GitHub repository, issue or PR that defines the
   item, or the path in this fork.
3. **Verify**: check each anchor (`gh api`, `gh issue list`, `gh pr list`);
   mark it `verified`, `unverified` (could not check) or `pending` (brief not
   delivered).
4. **Count**: groups covered / groups enumerated, rows verified / rows total,
   per source.
5. **Never guess silently**: every row that could not be verified goes into
   the unverified register with a reason and how to settle it.

`workKey` is the CodeDen session key. The session map from the original brief
is not in this session, so each row shows the worktree branch suffix (the last
four hex characters, e.g. `e225`) or `unknown`; the full key is marked in the
unverified register.

## Constraints and directives

These apply to every source in this plan.

- **Prevention first**: a timeout or a stuck worktree is a bug to prevent (work #114, #175, #752), not a retry to add.
- **Full model IDs**: always write the provider and the full model id; never a short alias.
- **SubQ default**: SubQ is the default provider; Ember is deprecated.
- **Fork only**: work happens in this fork; never post to the upstream repository.
- **Desktop rebuild** from the current main is pending.
- **#139** is an owner decision (protected optimization slices).
- **#695** guardrail deviation is flagged, not silently accepted.
- **Review and merge policy**: factory auto-merge, then post-merge audits.
- **Security boundaries**: scoped tokens, hard refusals, Landlock planned.

## The 11-group enumeration checklist

Source G's brief defines the canonical shape of a toolchain source as 11
groups. Every toolchain source follows it; the source's own brief fills each
group with its items.

1. Engines and runtimes
2. Rendering and graphics
3. DCC and asset formats
4. Middleware and services
5. Optimization budgets
6. Platform specifics
7. CI tiers
8. Version control
9. Testing and profiling
10. AI boundaries
11. Distribution and monetization

## Source index

| Source | Scope | Repository | Session(s) | Count |
| --- | --- | --- | --- | --- |
| A | Upstream issues | `leonvanzyl/codeden` | none | 22/22 open |
| B | Upstream pull requests | `leonvanzyl/codeden` | none | 15/14 open |
| C | CodeHarden hardening lists | `harperaa/codeharden` | none | 198/198 |
| D | ta1kun fork PRs and commit-level ports | `ta1kun/codeden`, `ryanthabot/codeden` | none | 41/41 + 31/31 |
| E | Owner items: #176, providers, toolchains | `MylesThePro1/codeden` | web, linux, android, xtool | 12/12 |
| F | Fork issues and PRs | `MylesThePro1/codeden` | all | 244/244 |
| G | Full game development pipeline | — | game `1281e6f2` | 75/75 |
| H | Everything else: embedded and niche | - | `3d0431c4` | 8/8 |
| I | Minecraft server pipeline | — | minecraft `de185791`, web `665c515e` | 69/69 |
| J | Competitive gaps | — | competitive-ide-mcp `a7dfce87`, competitive-extensibility `9afe623b`, competitive-reach `1a2e5349` | 8/8 |
| J2 | Competitive deep-dive | — | P0 `a7dfce87`, P1 `9afe623b`, P2/P3 `1a2e5349` | 10/10 |
| K | Every connection CodeDen is missing | — | model-provider-layer (new, id not given), `a7dfce87`, `9afe623b`, `1a2e5349`, router `97f15ef7` | 16/16 |
| L | Everything else: remaining gaps | — | `9afe623b`, `1a2e5349`, `8f87733e`, `ce4963af` | 15/15 |

## F0: Early reliability program (PRs #19–#83)

The fork's first reliability push, merged before the numbered sources. All of
these PRs are merged and are kept as history, not dropped.

| PR | Title |
| --- | --- |
| #19 | fix(desktop): update from this fork's releases, not the official feed |
| #20 | Clean up build tools that sessions leave running (#6) |
| #21 | fix(server): start sessions without waiting for the storage scan |
| #22 | fix(factory): keep builder report tools listed for the session's whole life |
| #23 | fix(utility): reuse one OpenCode server, wait for its models and pause on failures (#14) |
| #24 | fix(runner): find PowerShell and taskkill outside PATH |
| #25 | feat: fail over between models when one hits its limit |
| #38 | fix: keep a slow start from failing the session and show its step (#5) |
| #40 | fix(server): load Storage & runners page from cached sizes |
| #41 | feat(orchestration): add send-once preview/send contracts and minimal API stubs |
| #43 | fix(runner): harden build-daemon cleanup on session stop (#6) |
| #44 | fix: queue starts during runner drains and bound chat loads (#27) |
| #45 | feat: block may-train models on private projects (#10) |
| #46 | fix(factory): count every working session and open PR in the panel (#28) |
| #47 | feat(server): shared turn limit across all projects (#3) |
| #48 | fix(server): expire orphaned approvals when a session ends (#29) |
| #49 | feat(factory): Finish and pause resumes the factory after a restart (#18) |
| #51 | feat: performance mode for a 6-core laptop with 32 GB (#8) |
| #52 | fix: auto model failover on limits and endpoint-unavailable (#2, #39) |
| #53 | fix(providers): close idle OpenCode servers and resume them on the next message (#4) |
| #55 | feat(providers): ask less and recognise read-only PowerShell (#17) |
| #56 | feat: one place to answer and clear factory questions (#9) |
| #57 | fix(providers): retry OpenCode when its shared database is busy (#16) |
| #59 | feat(orchestration): finish Control page Send once end to end |
| #60 | fix(server): store runner events that arrive together in one transaction |
| #67 | fix(providers): treat OpenCode's shared database contention as temporary (#16) |
| #68 | fix(desktop): fork update feed and mine version order |
| #69 | fix(server): retry database writes when the database is busy (sweep of #16) |
| #70 | feat(providers): ask less, recognise read-only PowerShell, gate external actions (#17, #50) |
| #71 | fix(server): keep the storage meter's directory tree across restarts |
| #72 | fix(factory): recover from unloaded providers and name the setting in provider waits (#58) |
| #73 | fix: address CodeRabbit review of #52 endpoint failover |
| #74 | fix: scope OpenCode sign-in back-off to its sub-provider; stop realtime stuck-closed states |
| #76 | fix(orchestration): keep a conflicted send-once part's status |
| #77 | fix(updates): any mine.N outranks plain of same base |
| #78 | fix(web): restore socket state after a doubly-failed resync reload |
| #79 | feat(providers): run ordinary sibling-worktree work at Full (#50) |
| #82 | fix(runner): finish recovery after journal append failures |
| #83 | docs: competitor features survey with ranked shortlist for Romanica |

## A: Upstream issues

The 22 open issues in `leonvanzyl/codeden` (all 340 issues exist; open ones are listed, plus any closed one with a fork link).
Fork link is a port branch named `upstream-<n>-…` or a fork item with the same title.

| #554 | Feature Request: Gemini image generation by login, not API | OPEN | codeden/upstream-554-gemini-image-gen-7aa9 | 7aa9 | none | OPEN · port linked | review port |  |
| #562 | Support Pi.dev | OPEN | codeden/upstream-562-pi-dev-provider-9b3a | 9b3a | none | OPEN · port linked | review port |  |
| #564 | Proposal: UI translation (i18n) with Brazilian Portuguese (pt-BR) as the first extra lang… | OPEN | codeden/upstream-564-i18n-pt-br-c3f1 | c3f1 | #254 OPEN | OPEN · port linked | review port |  |
| #567 | Support Claude in Chrome (mcp__claude-in-chrome__*) in CodeDen sessions | OPEN | codeden/upstream-567-claude-in-chrome-9a90 | 9a90 | none | OPEN · port linked | review port |  |
| #573 | Feature: Giga-Factory | OPEN | codeden/upstream-573-giga-factory-evaluate-4add | 4add | #286 OPEN | OPEN · port linked | review port |  |
| #599 | macOS desktop becomes unresponsive while an attached runner sustains one CPU core | OPEN | codeden/upstream-599-macos-cpu-spin-4e8e | 4e8e | none | OPEN · port linked | review port |  |
| #603 | Global cap on concurrently active sessions, with a queue | OPEN | fork #3 (shared turn limit) | 9f14 | #47 MERGED | OPEN · covered by fork | verify |  |
| #609 | New feature: Add GitLab support via GitLab CLI (glab) | OPEN | codeden/upstream-609-gitlab-via-glab-427c | 427c | none | OPEN · port linked | review port |  |
| #647 | Feature request: Open remote CodeDen servers in the desktop app | OPEN | codeden/upstream-647-remote-servers-in-608e | 608e | #251 MERGED | OPEN · port linked | review port |  |
| #649 | Let the Software Factory split mixed features and choose builders by issue label | OPEN | fork #157 (factory split) | 9475 | #157 MERGED | OPEN · covered by fork | verify |  |
| #661 | Make dark mode easier to read in bright rooms | OPEN | codeden/upstream-661-bright-room-dark-mode-d358 | d358 | none | OPEN · port linked | review port |  |
| #682 | Feature: Gitea (and Forgejo) support for issues, PRs, checks and the factories | OPEN | codeden/upstream-682-gitea-forgejo-support-cdb7 | cdb7 | none | OPEN · port linked | review port |  |
| #685 | Windows Orchestrator stays on Working after Codex returns its final answer | OPEN | codeden/upstream-685-codex-stuck-working-9972 | 9972 | #260 MERGED | OPEN · port linked | review port |  |
| #687 | Allow the addition of routers for providers/models, such as FreeLLMAPI. | OPEN | codeden/upstream-687-provider-routers-97f1 | 97f1 | #290 OPEN | OPEN · port linked | review port |  |
| #697 | BitBucket Support | OPEN | codeden/upstream-697-bitbucket-support-cac9 | cac9 | #263 OPEN | OPEN · port linked | review port |  |
| #720 | Design: an issue-tracker seam (so a project's issues can live outside GitHub) | OPEN | codeden/upstream-720-tracker-seam-design-b8ce | b8ce | none | OPEN · port linked | review port |  |
| #754 | Dark Factory loses replacement PR association after automatic revert | OPEN | codeden/upstream-754-factory-revert-pr-6442 | 6442 | #230 MERGED | OPEN · port linked | review port |  |
| #756 | GitHub Actions Usage & Budget Management for Software and Dark Factories | OPEN | factory/budget | unknown | none | OPEN | triage as factory/budget |  |
| #759 | Process hangs with high CPU/RAM usage with `npx codeden` in WSL | OPEN | reliability | unknown | none | OPEN | triage as reliability |  |
| #763 | Risk classifier: inline scripts with JSDoc `/**` or `../` imports ask at every level | OPEN | autonomy/autoapprove session 28dd90a6 | 28dd | none | OPEN · owner-mapped | verify mapping |  |
| #765 | Per-project switch to let agent-started sessions run Unrestricted (off by default) | OPEN | autonomy/autoapprove session 28dd90a6 | 28dd | none | OPEN · owner-mapped | verify mapping |  |
| #771 | Let a project run teardown commands and declare disposable ignored files, so worktrees wi… | OPEN | worktree/cleanup session 870c494c | 870c | none | OPEN · owner-mapped | verify mapping |  |

Snapshot note: the brief's 22 open issues are listed. Live `gh` at generation shows 24: #772 and #773 are newer than the brief. Since the snapshot, upstream closed #695, #732, #737, #738 and #752 (the fork already covered #738 via #119 and #752 via the worktree/cleanup line `870c494c`). Rows mapped to sessions are owner-mapped, not gh-verified.

## B: Upstream pull requests

415 upstream PRs exist; the 15 open ones are listed, plus any closed or merged one with a fork link.
The owner's brief said 14 open; gh shows 15 at generation time, so the brief is one behind.

| # | Title | State | Port / fork link | workKey | Live PR | Status | Next action | Dependency |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| #596 | feat: project groups with shared skills and shared memory | OPEN | none | unknown | none | OPEN | triage / port |  |
| #604 | fix(runner): keep CodeDen responsive under streaming load | OPEN | none | unknown | none | OPEN | triage / port |  |
| #645 | feat: per-project tech debt view with idempotent issue import | OPEN | none | unknown | none | OPEN | triage / port |  |
| #667 | feat(web): selectable and customizable themes | OPEN | fork #184 | unknown | none | OPEN · port linked | review port |  |
| #668 | fix(server): store runner events that arrive together in one transaction | OPEN | fork #60 | unknown | #60 MERGED | OPEN · port linked | review port |  |
| #696 | feat: add an Unrestricted permission level that never asks | OPEN | none | unknown | none | OPEN | triage / port |  |
| #699 | refactor(server): move GitHub Issues behind a tracker-neutral IssueTracker seam | OPEN | none | unknown | none | OPEN | triage / port |  |
| #727 | feat(projects): let users permanently delete a local project folder from the sidebar | OPEN | none | unknown | none | OPEN | triage / port |  |
| #728 | feat(projects): let users create a new local project folder directly from the project pic… | OPEN | none | unknown | none | OPEN | triage / port |  |
| #729 | feat: configurable attachment limits and streaming file uploads | OPEN | fork #196 | unknown | none | OPEN · port linked | review port |  |
| #731 | feat(voice): on-demand read aloud and native local Kokoro TTS | OPEN | none | unknown | none | OPEN | triage / port |  |
| #739 | fix(web): fit the Add project dialog and folder browser on a phone | OPEN | none | unknown | none | OPEN | triage / port |  |
| #740 | feat(web): offer Photos and Files when attaching on a touch screen | OPEN | none | unknown | none | OPEN | triage / port |  |
| #753 | fix(providers): keep read-only role sessions in Cursor's agent mode | OPEN | fork #246 | unknown | #246 MERGED | OPEN · port linked | review port |  |
| #755 | feat: add pluggable repo providers and full Gitea support | OPEN | none | unknown | none | OPEN | triage / port |  |

## C: CodeHarden

Full lists from `harperaa/codeharden`: 38 issues and 160 pull requests.
Classes: `applied` = a merged fork port; `applies` = a fork port exists but is unmerged, or needs triage; `not-applicable` = CodeHarden's own identity, release or sync; `rejected-reason` = checked and declined (none recorded yet). Matching is a title-token lead, not proof.

### C open issues (live)

| # | Title | State | Class | Note |
| --- | --- | --- | --- | --- |
| #72 | Migrate the runner to cross-spawn 8 | OPEN | applies | owner: port in fork PR #249 |
| #100 | pnpm test fails to start on a busy machine: projects get different maxWorkers | OPEN | applies | owner: port in fork PR #228 |
| #225 | Sidebar: Verification row renders indented at launch, then snaps left after a c… | OPEN | applies | no fork match yet; triage |
| #232 | Stopping an OpenCode session doesn't end its process | OPEN | applies | no fork match yet; triage |
| #235 | Approval gate asks "Accesses CodeDen's own home" for ordinary commands inside a… | OPEN | applies | no fork match yet; triage |

| Item | Title | State | Class | Note |
| --- | --- | --- | --- | --- |
| issue #31 | Fix failing build (macos-latest) on the default branch | CLOSED | applies | no match yet; triage |
| issue #32 | Say Hi | CLOSED | applies | no match yet; triage |
| issue #51 | Dev Servers page: see every dev preview across projects and stop them | CLOSED | applies | no match yet; triage |
| issue #57 | test: remaining coverage gaps from the 2026-11-26 review | CLOSED | applies | no match yet; triage |
| issue #59 | Dev preview: the confirmation dialog's buttons can fall off a short window | CLOSED | applies | no match yet; triage |
| issue #64 | feat(server): provider-neutral cloud sandbox layer with a scripted fake backend (clo… | CLOSED | applies | no match yet; triage |
| issue #72 | Migrate the runner to cross-spawn 8 | OPEN | applies | port branch: fork #208 (overlap 4) |
| issue #76 | Fix failing build (macos-latest) on the default branch | CLOSED | applies | no match yet; triage |
| issue #79 | Desktop: the x64 app under Rosetta does not quit within 300 s of SIGTERM in the rele… | CLOSED | applies | no match yet; triage |
| issue #96 | Fix failing build and sign (macos-latest), build and sign (windows-latest) on the de… | CLOSED | applies | no match yet; triage |
| issue #100 | pnpm test fails to start on a busy machine: projects get different maxWorkers | OPEN | applies | port branch: fork #181 (overlap 9) |
| issue #101 | Test gaps: sandbox wake rules, Sandboxes page live actions, compute report, public l… | CLOSED | applies | no match yet; triage |
| issue #105 | Check the published npm package after a publish | CLOSED | not-applicable | CodeHarden's own identity, release or sync |
| issue #106 | setup-fork.sh: report whether the required status checks are set on the working bran… | CLOSED | not-applicable | CodeHarden's own identity, release or sync |
| issue #107 | CI: fail when a change to the approval classifier loosens a verdict against the base… | CLOSED | applies | port branch: fork #219 (overlap 10) |
| issue #108 | Docs guard: fail when a doc or comment describes behaviour that was removed | CLOSED | applies | port branch: fork #221 (overlap 8) |
| issue #109 | Sync reviews: one script for the mechanical steps, so the review judges only the diff | CLOSED | applies | no match yet; triage |
| issue #110 | Desktop release: start-and-quit check for the Windows and Linux installers | CLOSED | applies | port branch: fork #240 (overlap 4) |
| issue #111 | Scheduled end-to-end run on the working branch | CLOSED | applies | no match yet; triage |
| issue #118 | Verification phase 1: records and contracts | CLOSED | applies | no match yet; triage |
| issue #119 | Agent guide: say which shell command forms stop for approval, so sessions don't stal… | CLOSED | applies | no match yet; triage |
| issue #126 | Config file editor: the .git write block is case-sensitive | CLOSED | applies | no match yet; triage |
| issue #127 | Git push route: a remote starting with - is read as a git option | CLOSED | applies | no match yet; triage |
| issue #129 | Migrate to hono 5 | CLOSED | applies | no match yet; triage |
| issue #130 | Desktop packaging: tar, minimatch and glob advisories need majors electron-builder d… | CLOSED | applies | no match yet; triage |
| issue #133 | Verification phase 2a: verification mode's core run and the on-request path | CLOSED | applies | no match yet; triage |
| issue #136 | Fix failing Playwright end-to-end on the default branch | CLOSED | applies | no match yet; triage |
| issue #137 | Nightly end-to-end run failed | OPEN | applies | no match yet; triage |
| issue #139 | test: remaining coverage gaps from the 2026-12-10 review | CLOSED | applies | no match yet; triage |
| issue #143 | Fix failing Build, test and install on the default branch | CLOSED | applies | no match yet; triage |
| issue #144 | Verification phase 2b: preflight, outside review tools and the late-alert run | CLOSED | applies | no match yet; triage |
| issue #153 | Verification phase 2b follow-ups: late reports, comparison cache, failed-run report,… | CLOSED | applies | no match yet; triage |
| issue #154 | Verification phase 3: the Verification page | CLOSED | applies | no match yet; triage |
| issue #157 | Verification: outside-alert follow-ups from #156's review | CLOSED | applies | no match yet; triage |
| issue #166 | Fix failing Real-browser and real-process suites on the default branch | CLOSED | applies | no match yet; triage |
| issue #171 | Fix failing Real-browser and real-process suites on the default branch | CLOSED | applies | no match yet; triage |
| issue #173 | Fix failing Mirror upstream main, 48 hours behind on the default branch | CLOSED | applies | no match yet; triage |
| issue #182 | Fix failing Real-browser and real-process suites on the default branch | CLOSED | applies | no match yet; triage |
| PR #1 | feat: show the CodeHarden and upstream CodeDen versions everywhere a version is shown | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #2 | feat: point self-update and desktop updates at CodeHarden's own channel | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #3 | feat(release): add the manual npm release script and skill | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #4 | feat: bring nine pending upstream pull requests into harden | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #5 | feat(release): add release.sh and publish.sh, and run release.sh from the sync workf… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #6 | ci(sync): leave sync pull requests that touch scripts/harden/ for a manual merge | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #7 | ci: run the tests locally before a push while CI's test step is switched off | MERGED | applies | no match yet; triage |
| PR #8 | feat(sync): fork-friendly variables and setup-fork.sh | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #9 | feat: CodeHarden is its own app, with its own name, app id and home | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #10 | ci: build and publish the desktop installers of a release, by hand | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #11 | test(harden): fail when an upstream merge brings upstream's identity back | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #12 | feat(web): name the page and the installed web app after the product | MERGED | applies | no match yet; triage |
| PR #13 | feat(server): give Docker sandboxes the fork's own names | MERGED | applies | no match yet; triage |
| PR #14 | ci: per-system signing secrets and a strict check for signed macOS builds | MERGED | applies | no match yet; triage |
| PR #15 | feat(harden): a red and white shield logo, the CodeHarden wordmark and its own icons | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #16 | feat: Secure Foundation, a new project from the template with a hands-off setup (1 o… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #17 | feat: Secure Foundation Connections, sign-in state and login buttons for Convex and … | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #18 | feat: Secure Foundation deploy option, a GitHub repository and a Vercel dev deploy, … | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #19 | feat: Secure Foundation setup ends with what was created and where to remove it | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #20 | fix(harden): the update banner of a source build says CodeHarden and no longer repor… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #21 | sync: upstream 774f02fa (2026-11-23) | MERGED | applies | no match yet; triage |
| PR #22 | docs: the project vision is CodeHarden's own | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #23 | fix(harden): make the first upstream sync mergeable (drift guard entry, pre-push hoo… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #24 | ci: tests back in CI for pull requests into harden, a light pre-push hook, and the o… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #25 | fix(harden): a session may sign in to npm for a publish, and a publish E404 is expla… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #26 | feat(secure-foundation): one form with a Go button and a verification view | MERGED | applies | no match yet; triage |
| PR #27 | feat: dev preview, a project's dev server run where a session works | MERGED | applies | no match yet; triage |
| PR #28 | chore(sync): merge upstream 774f02fa (CodeDen 0.7.9); OpenCode slash commands stay p… | MERGED | applies | no match yet; triage |
| PR #29 | feat(harden): follow-ups to upstream 0.7.9: provider switch off by default, the fork… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #30 | feat(secure-foundation): new projects start with automatic work off | MERGED | applies | no match yet; triage |
| PR #33 | feat(web): greet empty sessions with Hi | MERGED | applies | no match yet; triage |
| PR #34 | ci: require an approval before the installers are signed and published | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #35 | feat(secure-foundation): fill in the dev preview's settings for a new project | MERGED | applies | no match yet; triage |
| PR #36 | docs(readme): say CodeHarden throughout, credit the CodeDen repository on top | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #37 | fix(web): make the dev preview settings' button follow the state | MERGED | applies | no match yet; triage |
| PR #38 | feat(harden): hold the 48-hour sync cooldown on every path | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #39 | feat(secure-foundation): list the repository secrets the project's workflows need | MERGED | applies | no match yet; triage |
| PR #40 | fix(server): Secure Foundation follows the template's install and dev deploy step by… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #41 | test(desktop): the update test expects the channel's own repository | MERGED | applies | no match yet; triage |
| PR #42 | fix(server): Secure Foundation checks the Claude token instead of asking for it | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #43 | fix(server): Secure Foundation takes the template's "Skip for now" for the Claude to… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #44 | feat(secure-foundation): requirements page before the workflow starts | MERGED | applies | no match yet; triage |
| PR #45 | feat(dev-preview): fill in the settings for a CodeHarden checkout | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #46 | fix(desktop): refuse to pack installers as codeharden in a fork without PACKAGE_NAME | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #47 | Update the project vision | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #48 | feat(automations): ship the two upstream-sync review automations for hardened forks | MERGED | applies | no match yet; triage |
| PR #49 | feat(dev-preview): show the switch on every thread, off until a person switches it on | MERGED | applies | no match yet; triage |
| PR #50 | feat(automations): stagger a new project's scheduled starter automations | MERGED | applies | port branch: fork #242 (overlap 5) |
| PR #52 | fix(dev-preview): install again when the dependencies are gone, and suggest a prepar… | MERGED | applies | no match yet; triage |
| PR #53 | feat(dev-preview): Dev Servers page to see every dev preview and stop them | MERGED | applies | no match yet; triage |
| PR #54 | sync: upstream b0b2a5a8 (2026-11-25) | CLOSED | applies | no match yet; triage |
| PR #55 | feat(harden): quarantine upstream commits for 48 hours before a sync | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #56 | test: cover the sandbox clone check, the diff parsers and the role fallback rules | MERGED | applies | no match yet; triage |
| PR #58 | test: cover the running-server check, provider failures, skill switches and project … | MERGED | applies | no match yet; triage |
| PR #60 | fix(web): the dev preview confirmation fits a short window | MERGED | applies | no match yet; triage |
| PR #61 | sync: upstream b0b2a5a8 (2026-11-28) | MERGED | applies | no match yet; triage |
| PR #62 | feat(harden): one 48-hour wait for upstream changes, before they are processed | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #63 | docs: plan for cloud sandbox runners (Vercel first) | CLOSED | applies | no match yet; triage |
| PR #65 | feat(server): provider-neutral cloud sandbox layer with a scripted fake backend | CLOSED | applies | no match yet; triage |
| PR #66 | feat: cloud sandbox runners (Vercel first) | CLOSED | applies | no match yet; triage |
| PR #67 | feat: cloud sandbox runners (Vercel first) | MERGED | applies | no match yet; triage |
| PR #68 | fix(harden): sync-merge.sh waits for the checks the approval label started | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #69 | docs: bring the vision's upstream-sync sentence in line with the single 48-hour quar… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #70 | feat(harden): decision style for the project managers and the orchestrator | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #71 | feat(harden): Dashboard for everything that needs you, across projects | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #73 | chore(deps): weekly dependency updates | MERGED | applies | no match yet; triage |
| PR #74 | sync: upstream c7824fb1 (2026-12-01) | MERGED | applies | no match yet; triage |
| PR #75 | docs(harden): keep sync review records in the session report | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #77 | fix(desktop): give the server five minutes to start under Rosetta | MERGED | applies | no match yet; triage |
| PR #78 | docs: README with product images, cloud sandboxes and the Dashboard | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #80 | fix(desktop): the quit watchdog ends an app whose shutdown hangs after Electron clos… | MERGED | applies | no match yet; triage |
| PR #81 | feat(harden): a release code on the desktop installers' approval | MERGED | applies | port branch: fork #240 (overlap 4) |
| PR #82 | fix(desktop): ship the runner bundle so the desktop app can prepare Vercel sandboxes | MERGED | applies | no match yet; triage |
| PR #83 | docs: CodeHarden images throughout, images under the right sections | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #84 | fix(desktop): review follow-ups for the runner bundle lookup | MERGED | applies | port branch: fork #218 (overlap 4) |
| PR #85 | fix(web): fill SetΓÇª with the token from the setup-token terminal, and tidy pasted … | MERGED | applies | no match yet; triage |
| PR #86 | fix(server): Vercel runner that starts after the first link; say why a sandbox start… | MERGED | applies | no match yet; triage |
| PR #87 | feat(harden): What's new lists every release since the running one | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #88 | fix(harden): What's new keeps a version's own changelog notes when there is no list | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #89 | feat(sandboxes): guided Vercel setup, required/optional panels, guarded project chan… | MERGED | applies | no match yet; triage |
| PR #90 | fix(server): count a sandbox run once and show compute apart from tokens | MERGED | applies | no match yet; triage |
| PR #91 | feat(harden): timestamps on a conversation's messages and turns | MERGED | applies | port branch: fork #233 (overlap 5) |
| PR #92 | feat(harden): Prod preview builds a session's branch and runs it beside the app | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #93 | fix(harden): message timestamps review follow-ups | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #94 | docs: recapture six product screenshots from the current build | MERGED | applies | no match yet; triage |
| PR #95 | fix(sandboxes): let a person state the Vercel plan when it can't be read | MERGED | applies | no match yet; triage |
| PR #97 | fix(harden): protected paths are compared the way the file system compares them | MERGED | applies | port branch: fork #234 (overlap 7) |
| PR #98 | fix(harden): Prod preview follow-up fixes | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #99 | sync: upstream caebbedd (2026-12-02) | MERGED | applies | no match yet; triage |
| PR #102 | test: cover the compute ledger's day split, the Dashboard merge rule and the files a… | MERGED | applies | no match yet; triage |
| PR #103 | test(harden): direct tests for sandbox wakes, the live Sandboxes page, the compute r… | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #104 | sync: upstream e386e200 (2026-12-06) | MERGED | applies | no match yet; triage |
| PR #112 | docs: how CodeHarden verifies changes, syncs, releases and updates | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #113 | feat(harden): check the published npm package after a publish | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #114 | docs: design for verification mode, records and the Verification page | MERGED | applies | no match yet; triage |
| PR #115 | feat(harden): setup-fork.sh reports the working branch's protection, read only | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #116 | ci(harden): fail when a classifier change loosens a verdict against the base branch | MERGED | applies | port branch: fork #219 (overlap 9) |
| PR #117 | ci(desktop): start the Linux and Windows apps before their installers are uploaded | MERGED | applies | port branch: fork #240 (overlap 4) |
| PR #120 | feat(server): verification records and contracts (phase 1) | MERGED | applies | no match yet; triage |
| PR #121 | test(harden): docs guard fails when a doc or comment describes removed behaviour | MERGED | applies | port branch: fork #221 (overlap 7) |
| PR #122 | docs: verification design keeps lessons and uses unused efficiency; overview roadmap… | MERGED | applies | no match yet; triage |
| PR #123 | feat(harden): sync-review.sh for the sync reviews' mechanical steps | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #124 | docs: say which shell command forms stop for approval in AGENTS.md | MERGED | applies | no match yet; triage |
| PR #125 | ci: nightly end-to-end run on the working branch | MERGED | applies | no match yet; triage |
| PR #128 | fix(runner): refuse a push remote that starts with - | MERGED | applies | no match yet; triage |
| PR #131 | chore(deps): weekly dependency updates | CLOSED | applies | no match yet; triage |
| PR #132 | docs: verification overview up to date | MERGED | applies | no match yet; triage |
| PR #134 | feat(server): verification mode's core run and the on-request path (phase 2a) | MERGED | applies | no match yet; triage |
| PR #135 | feat(sandboxes): OpenCode signs in at an OpenAI-compatible endpoint in sandboxes | MERGED | applies | no match yet; triage |
| PR #138 | fix(web): make the Playwright end-to-end suite pass on the Linux runner | MERGED | applies | no match yet; triage |
| PR #140 | test: cover GitHub event diffing, projection rows and the Dashboard brief's input | MERGED | applies | no match yet; triage |
| PR #141 | test(server): cover the remaining gaps from the 2026-12-10 coverage review | MERGED | applies | no match yet; triage |
| PR #142 | sync: upstream 621515ea (2026-12-10) | MERGED | applies | no match yet; triage |
| PR #145 | test(server): fix factory-hold-readings test after the upstream heldIssues change | MERGED | applies | no match yet; triage |
| PR #146 | test: restore the security and data-loss suites upstream #708 deleted | MERGED | applies | no match yet; triage |
| PR #147 | ci: split CI into parallel jobs with sharded tests, keep CI result | MERGED | applies | no match yet; triage |
| PR #148 | fix(providers): let read-only sessions run quoted operators every shell reads alike | MERGED | applies | port branch: fork #243 (overlap 5) |
| PR #149 | feat(server): verification phase 2b: preflight, outside review tools and the late-al… | MERGED | applies | no match yet; triage |
| PR #150 | test(providers): make the fork's OpenCode commands test independent of file order | MERGED | applies | no match yet; triage |
| PR #151 | test(providers): check the OpenCode command route ships switched off | MERGED | applies | no match yet; triage |
| PR #152 | test: fix the review findings on the restored suites | MERGED | applies | no match yet; triage |
| PR #155 | feat(verification): the Verification page under the Dashboard (phase 3a) | MERGED | applies | no match yet; triage |
| PR #156 | fix(server): verification phase 2b follow-ups (#153 items 1ΓÇô13) | MERGED | applies | no match yet; triage |
| PR #158 | fix(server): outside-alert follow-ups from #156's review | MERGED | applies | no match yet; triage |
| PR #159 | feat: verification phase 3b: the factory's work, process records, fix-forward escape… | MERGED | applies | no match yet; triage |
| PR #160 | feat(verification): faster reruns, phase 4a: reuse the review, delta reviews, full r… | MERGED | applies | no match yet; triage |
| PR #161 | fix(web): Verification row level with Dashboard, with an in-verification count | MERGED | applies | no match yet; triage |
| PR #162 | feat(web): fold the Verification page's projects, with a summary line and kept choic… | MERGED | applies | no match yet; triage |
| PR #163 | fix(web): put Prod preview on Dev preview's line, and say what each is | MERGED | applies | no match yet; triage |
| PR #164 | fix(server): verification lists only CI checks every pull request gets | MERGED | applies | no match yet; triage |
| PR #165 | feat: verification learning loop (phase 5) | MERGED | applies | no match yet; triage |
| PR #167 | test(server): give the killed-server lifecycle test room to start on a busy CI runner | MERGED | applies | port branch: fork #218 (overlap 4) |
| PR #168 | sync: upstream 7f9a2093 (2026-12-11) | CLOSED | applies | no match yet; triage |
| PR #169 | fix(server): file APIs check the resolved path | MERGED | applies | no match yet; triage |
| PR #170 | fix(providers): read-only: refuse more GitHub write forms; ask before login-file rea… | MERGED | applies | port branch: fork #243 (overlap 6) |
| PR #172 | fix(server): keep the server up when the sandbox sweep can't read the keychain | MERGED | applies | no match yet; triage |
| PR #174 | sync: upstream f1eb4547 (2026-12-13) | CLOSED | applies | no match yet; triage |
| PR #175 | sync: upstream 3468747d (2026-12-14) | CLOSED | applies | no match yet; triage |
| PR #176 | test: keep the fork's checks valid across the upstream 0.7.20 sync | CLOSED | applies | no match yet; triage |
| PR #177 | chore(deps): weekly dependency updates | MERGED | applies | no match yet; triage |
| PR #178 | sync: upstream f25e5bf8 (2026-12-15) | CLOSED | applies | no match yet; triage |
| PR #179 | docs(security): post-quantum plan for CodeHarden's own crypto | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #180 | feat(cli): require Node.js 24.5.0 for hybrid post-quantum TLS, and guard the default | MERGED | applies | port branch: fork #225 (overlap 5) |
| PR #181 | docs(security): post-quantum git to GitHub over SSH remotes | MERGED | applies | no match yet; triage |
| PR #183 | test(server): keep the killed-server lifecycle test off the real keychain | MERGED | applies | no match yet; triage |
| PR #184 | sync: upstream 7745645a (2026-12-16) | CLOSED | applies | no match yet; triage |
| PR #185 | fix(server): keep the fork's sandboxes working with upstream's sandbox service | MERGED | applies | no match yet; triage |
| PR #186 | feat(server): don't offer upstream's Box backend in CodeHarden | MERGED | not-applicable | CodeHarden's own identity, release or sync |
| PR #187 | feat(server): take more settings and actions from this computer only | MERGED | applies | no match yet; triage |
| PR #188 | test: keep the fork's tests valid across the upstream 0.13.2 sync | MERGED | applies | no match yet; triage |
| PR #189 | fix(server): keep worktree cleanup settings and open PRs' worktrees through upstream… | MERGED | applies | port branch: fork #226 (overlap 6) |
| PR #190 | feat(server): keep the factory's app preview, and moving the user's checkout, off un… | MERGED | applies | no match yet; triage |
| PR #191 | feat(server): keep the factory's "Require CI" rule through upstream's CI policy | MERGED | applies | no match yet; triage |
| PR #192 | feat(server): offer agent CLI updates only once a release is 48 hours public | MERGED | applies | no match yet; triage |
| PR #193 | test(server): hold the runner image's agent CLIs to exact releases | MERGED | applies | no match yet; triage |
| PR #194 | feat(server): cap the text dictation hints scan per message | MERGED | applies | no match yet; triage |
| PR #195 | test(scripts): check the call sites the upstream 0.13 sync brings, and list the fork… | MERGED | applies | no match yet; triage |
| PR #196 | feat: keep Antigravity CLI off, and ask before a repository's agent config is used | MERGED | applies | port branch: fork #197 (overlap 7) |
| PR #197 | fix(server): leave a settings file the schema refuses as it is | MERGED | applies | no match yet; triage |
| PR #198 | sync: upstream 7745645a (2026-12-16-2) | OPEN | applies | no match yet; triage |
## D: ta1kun fork PRs and commit-level ports

All 22 PRs from `ta1kun/coden` were enumerated. A port is confirmed when its merge commit is in the fork's history;
local refs (`ta1kun/prN`) without a merge are listed as such.

| PR | Title | State | Commit-level port | Status | Next action |
| --- | --- | --- | --- | --- | --- |
| #1 | feat: Gitea and Forgejo as a project forge (#682) | CLOSED | not in fork history | pending | review close reason |
| #2 | feat: Gitea and Forgejo as a project forge, on the fork's main (#682) | MERGED | merged in fork at c3717f58 | done | none |
| #3 | fix: point a non-GitHub origin at the repository host instead of a dead end (#682) | MERGED | merged in fork at bccc05a5 | done | none |
| #4 | feat: connect Gitea projects through gt (gitea-cli), with tea as fallback (#682) | MERGED | merged in fork at ca23e802 | done | none |
| #5 | feat: upstream 0.7.14, and Gitea wherever a project meets its host (#682) | MERGED | merged in fork at 2fbeb0df | done | none |
| #6 | feat(server): evidence files, automatic revert and host-aware factory notes on Gitea | MERGED | merged in fork at 3602fb99 | done | none |
| #7 | feat(server): Docker sandboxes for Gitea projects | MERGED | merged in fork at 1b5adb07 | done | none |
| #8 | feat(web): context meter in every chat's header | MERGED | merged in fork at e0a5f97f | done | none |
| #9 | fix(web): show a chat's last context figure as soon as it opens | MERGED | merged in fork at d96bdedb | done | none |
| #10 | chore: merge upstream v0.7.16 into the fork | MERGED | merged in fork at e62d8db5 | done | none |
| #11 | chore: sync fork with upstream v0.7.18 | MERGED | merged in fork at 57ea73be | done | none |
| #12 | feat(web): Alt+Enter inserts a newline in the composer | MERGED | merged in fork at b908ee71 | done | none |
| #13 | fix(web): keep follow-up chips on one scrolling row | MERGED | merged in fork at dedefe39 | done | none |
| #14 | fix(web): scroll the follow-up chip row with the mouse wheel | MERGED | merged in fork at 1a795e1a | done | none |
| #15 | chore: merge upstream v0.7.19 into fork main | MERGED | merged in fork at 5b7a4952 | done | none |
| #16 | feat(web): run shell code blocks in the bottom terminal | MERGED | local ref only (ta1kun/pr16) | pending | port |
| #17 | chore: sync fork with upstream v0.7.20 | MERGED | not in fork history | pending | port |
| #18 | fix(web): Add project and attachments on a phone, plus create folders from the picker | MERGED | not in fork history | pending | port |
| #19 | chore: merge upstream v0.13.2 into fork main | MERGED | not in fork history | pending | port |
| #20 | docs: FORK.md feature manifest, sync procedure and a CI check for lost fork features | MERGED | not in fork history | pending | port |
| #21 | feat: choose where Add project clones a repository | MERGED | not in fork history | pending | port |
| #22 | refactor: isolate fork features in fork-owned files | MERGED | not in fork history | pending | port |

### Commit-level ports

| Port | Title | State | Evidence | Next action |
| --- | --- | --- | --- | --- |
| #669 | fix(web): draw huge diffs a page at a time so they can't freeze the window | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #670 | fix(test): measure the machine once per test run | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #671 | fix(server): add an existing clone of the same repository instead of refusing it | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #672 | fix(factory): show every held issue, and drop a closed PR from the merge checks | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #674 | feat: resolve triage decisions when their issue closes, and let the PM resolve stale inbo… | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #675 | feat(web): show when each turn's reply was sent in the transcript | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #676 | fix(server): stop a late-answered send from stalling a session's queue | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #677 | fix(usage): add GPT-6.2 prices and price OpenAI cache writes | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #678 | fix(server): don't ask to take on an issue whose work is already running | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #679 | feat: let providers be turned off in Settings ΓåÆ Providers | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #681 | test(server): wait for the checks loop's cap again, not a round in between | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #690 | fix(providers): use supported OpenCode reasoning efforts | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| #696 | feat: add an Unrestricted permission level that never asks | OPEN | commit-level port (owner-listed) | verify the port in the fork history |
| #698 | fix(server): keep GitHub issue sync from dropping late-listed issues and comments | MERGED | commit-level port (owner-listed) | verify the port in the fork history |
| batched events | fix(server): store runner events that arrive together in one transaction | MERGED | fork PR #60 | done |
| delta cap | no matching fork PR found by title |  | unverified | search the history by commit |
| label paths | no matching fork PR found by title |  | unverified | search the history by commit |
| queue-once senders | feat(orchestration): finish Control page Send once end to end | MERGED | fork PR #59 | done |
| queued-wait display | perf(start): measure queued-start wait, the 31st+ tail and session.send under load (#114 … | OPEN | fork PR #267 | verify |

### D2: ryanthabot fork (31 open)

The owner's paste lists 31 open issues (23 active, not marked per row here). Classes are title-match leads against this fork.

| # | Title | State | Class | Fork evidence |
| --- | --- | --- | --- | --- |
| #12 | A control page for an owner running many projects | OPEN | already-fixed | merged match: fork #18 (overlap 5) |
| #18 | Control page: Daily summary across all projects, one screen, plain words | OPEN | already-fixed | merged match: fork #33 (overlap 9) |
| #71 | Updates wait for a click: the update mode defaults to notify instead of auto | OPEN | applies | no fork match yet; triage |
| #129 | A bare push is judged by the upstream alone, but push.default and remote refspe… | OPEN | applies | no fork match yet; triage |
| #134 | Restoring an abandoned role session leaves it stopped, so its restored queue is… | OPEN | applies | no fork match yet; triage |
| #135 | An abandoned switch that started a new session archives it in the DB but never … | OPEN | applies | no fork match yet; triage |
| #136 | The local audit can stay pending forever on a dirty builder worktree: nothing a… | OPEN | applies | no fork match yet; triage |
| #145 | The upstream sync writes values into GITHUB_OUTPUT unescaped, so a conflict pat… | OPEN | applies | no fork match yet; triage |
| #159 | A retarget inside a subshell or `bash -c` still bypasses the upstream check | OPEN | applies | no fork match yet; triage |
| #160 | Review verdicts stored before the redaction fix still hold secrets and are re-s… | OPEN | applies | no fork match yet; triage |
| #161 | The revert's requeue note keeps the raw start failure | OPEN | applies | no fork match yet; triage |
| #164 | Redact before applying the verdict's length limits, so masking can't push a sto… | OPEN | applies | no fork match yet; triage |
| #166 | The switch/retry probe waits a fixed 20 ms for the retry, so it can pass withou… | OPEN | applies | no fork match yet; triage |
| #173 | Settings ΓåÆ Providers help text says the role switch happens only at a usage l… | OPEN | applies | no fork match yet; triage |
| #174 | The archived-waiter test no longer exercises resumeTurnWaiters' archived cleanu… | OPEN | applies | no fork match yet; triage |
| #175 | The upstream-sync workflow test asserts the headRefOid check but not the BASE g… | OPEN | applies | no fork match yet; triage |
| #185 | gh release/run download writes files wherever --dir/-O points without asking, e… | OPEN | applies | no fork match yet; triage |
| #187 | A pending provider switch's 2-minute timeout timer keeps the server alive on sh… | OPEN | applies | no fork match yet; triage |
| #271 | The max-timer chunking is written twice, in auto-retry and in RoleLimitSwitch | OPEN | applies | no fork match yet; triage |
| #276 | A role moved off a provider that failed to start never returns to it once the p… | OPEN | applies | no fork match yet; triage |
| #285 | DESIGN.md and docs/factory-loop.md still say to resume the loop by hand after a… | OPEN | applies | no fork match yet; triage |
| #289 | A limit wait persisted before this fix on an already-archived session can still… | OPEN | applies | no fork match yet; triage |
| #290 | An ext:: URL set through -c remote.origin.url (or GIT_CONFIG_*) still isn't jud… | OPEN | applies | no fork match yet; triage |
| #299 | One sign-in error backs a model off for six hours, although sessions on it keep… | OPEN | applies | no fork match yet; triage |
| #311 | Tighten the mock getProjectGroupPlans comment and give repro-308.test.ts a desc… | OPEN | applies | no fork match yet; triage |
| #312 | Add a mock/server parity test for project-group endpoints (404 on get/update/de… | OPEN | applies | no fork match yet; triage |
| #313 | Unify the manual-resume regression settling with settleRegressions so the settl… | OPEN | applies | no fork match yet; triage |
| #314 | A regression's inbox item can linger when a person resumes while its revert is … | OPEN | applies | no fork match yet; triage |
| #315 | Filter the digest's handled list in SQL by kind, notify and resolvedAt instead … | OPEN | applies | no fork match yet; triage |
| #316 | Name the settled list in digest.ts's comment about the reads that go past the i… | OPEN | applies | no fork match yet; triage |
| #324 | Fix failing Report a held sync, Merge official main and check the result, Repor… | OPEN | applies | no fork match yet; triage |

## E: Owner items

| Item | Detail | Session / anchor | Evidence | Status | Next action |
| --- | --- | --- | --- | --- | --- |
| #176 | Remote agent API: scoped tokens for external agents (Claude/Codex/ChatGPT via tunnel). Refined: loopback-first; reuse the existing remote plumbing | no branch | issue OPEN | open | refine scope, then pick up |
| provider: acp | adapter in packages/providers/src/acp | none | present in repo | mapped | none |
| provider: antigravity | adapter in packages/providers/src/antigravity | none | present in repo | mapped | none |
| provider: claude | adapter in packages/providers/src/claude | none | present in repo | mapped | none |
| provider: codex | adapter in packages/providers/src/codex | none | present in repo | mapped | none |
| provider: cursor | adapter in packages/providers/src/cursor | none | present in repo | mapped | none |
| provider: fake | adapter in packages/providers/src/fake | none | present in repo | mapped | none |
| provider: opencode | adapter in packages/providers/src/opencode | none | present in repo | mapped | none |
| provider expansion: Gemini CLI | new adapter | `8486d3eb` | branch …-8486 | in progress | merge or verify |
| provider expansion: Grok Build | new adapter | `48996b95` | branch …-4899 | in progress | merge or verify |
| provider expansion: Kiro | new adapter | `1df83459` | branch …-1df8 | in progress | merge or verify |
| provider expansion: Pi.dev | new adapter | `9b3afd3b` | branch …-9b3a (also …-4d10) | in progress | merge or verify |
| provider expansion: Muse Code | new adapter | `d01a4d13` | branch …-d01a | in progress | merge or verify |
| provider expansion: fx | new adapter (same session as Muse Code) | `d01a4d13` | branch …-d01a | in progress | merge or verify |
| provider expansion: generic ACP | any-ACP registration | `819c4454` | branch …-819c (also …-bbf1) | in progress | merge or verify |
| toolchain: web | session 665c515e; parts 1 and 2; planned docs/web-toolchain.md | 665c515e | briefed | mapped | none |
| toolchain: linux | session c6e7944d; parts 1 and 2; planned docs/linux-toolchain.md | c6e7944d | briefed | mapped | none |
| toolchain: android | session caf5858c; part 1; planned docs/android-toolchain.md | caf5858c | briefed | mapped | none |
| toolchain: xtool (iOS on Windows) | session eeee66aa; part 1; planned docs/xtool-toolchain.md | eeee66aa | briefed | mapped | none |

## F: Fork issues and PRs

Every number 1–244 in `MylesThePro1/coden`, issues and PRs together. `PR` is the live pull request for that item;
`workKey` is the branch suffix when a branch exists; `Status` and `Next action` combine the issue and PR state.

### Program index

| Program | Issues | Found | Open | Done | Note |
| --- | --- | --- | --- | --- | --- |
| Reliability | 114, 128, 168, 175 | 4/4 | 1 | 3 |  |
| Optimization | 131–139 | 9/9 | 1 | 8 |  |
| Competitor | 84–107 | 24/24 | 1 | 23 | overlaps other programs |
| Factory | 100, 101, 103, 105, 172 | 5/5 | 2 | 3 |  |
| Close-outs | 1, 12, 18, 26, 91, 106 | 6/6 | 1 | 5 |  |
| Agent-filed mirrors | 176–242 | 67/67 | 37 | 30 | overlaps other programs |

| # | Title | Type | workKey | PR | Status | Next action | Dependency |
| --- | --- | --- | --- | --- | --- | --- | --- |
| #1 | Sessions wait on "Starting" behind a full storage scan | issue | c164 | none | done | none |  |
| #2 | Switch models when one is limited, and spread work across models | issue | 96e8 | none | done | none |  |
| #3 | Limit active sessions across all projects, using free memory | issue | 9f14 | none | closed | verify |  |
| #4 | Close idle OpenCode servers and reopen them when needed | issue | 305b | none | done | none |  |
| #5 | Slow start-up shouldn't fail a session or look stuck | issue | 31ca | #38 MERGED | done | none |  |
| #6 | Clean up build tools that sessions leave running | issue | 6609 | none | closed | verify |  |
| #7 | Keep the app fast while many agents are writing | issue | 35c8 | #60 MERGED | done | none |  |
| #8 | Performance mode for a 6-core laptop with 32 GB | issue | 5724 | none | closed | verify |  |
| #9 | One place to answer and clear factory questions | issue | afd2 | #56 MERGED | done | none |  |
| #10 | Choose which models may see private projects | issue | 11ce | #45 MERGED | done | none |  |
| #11 | Keep this version up to date with the official one | issue | unknown | none | closed | verify |  |
| #12 | Review the official open pull requests and issues | issue | 18bd | none | branch, no PR | open PR |  |
| #13 | Factory sessions open without the codeden MCP tools, so their reports… | issue | unknown | none | closed | verify |  |
| #14 | Titles and suggestions fail with "Model not found", starting a server… | issue | unknown | none | closed | verify |  |
| #15 | Process clean-up never works when powershell.exe isn't on PATH | issue | unknown | none | closed | verify |  |
| #16 | Turns fail with "Failed to execute statement" when many sessions run | issue | d785 | none | done | none |  |
| #17 | Ask for fewer approvals without lowering safety | issue | 9b56 | #55 MERGED | done | none |  |
| #18 | A control page for an owner running many projects | issue | e4ea | none | done | none |  |
| #19 | fix(desktop): update from this fork's releases, not the official feed | PR | 5ff8 | #19 MERGED | done | none |  |
| #20 | Clean up build tools that sessions leave running (#6) | PR | a262 | #20 MERGED | done | none |  |
| #21 | fix(server): start sessions without waiting for the storage scan | PR | 8edc | #21 MERGED | done | none |  |
| #22 | fix(factory): keep builder report tools listed for the session's whol… | PR | a5d4 | #22 MERGED | done | none |  |
| #23 | fix(utility): reuse one OpenCode server, wait for its models and paus… | PR | 83f0 | #23 MERGED | done | none |  |
| #24 | fix(runner): find PowerShell and taskkill outside PATH | PR | b0bb | #24 MERGED | done | none |  |
| #25 | feat: fail over between models when one hits its limit | PR | d5f0 | #25 MERGED | done | none |  |
| #26 | Survey the other CodeDen forks for fixes and features worth bringing … | issue | c345 | none | done | none |  |
| #27 | Runner draining rejects new sessions outright; chats must always load | issue | 876c | #44 MERGED | done | none |  |
| #28 | Factory panel shows 0/20 agents working while sessions are running | issue | eddc | #46 MERGED | done | none |  |
| #29 | Orphaned approval prompts outlive their session and can't be cleared … | issue | b5e0 | #48 MERGED | done | none |  |
| #30 | Control page: Proof — test results, screenshot/recording, what was no… | issue | 29b7 | #95 MERGED | done | none |  |
| #31 | Control page: Deadlines — dated work moves up by itself and warns ear… | issue | 799a | #115 MERGED | done | none |  |
| #32 | Control page: Send once — one instruction split by project, tracked u… | issue | unknown | none | closed | verify |  |
| #33 | Control page: Daily summary across all projects, one screen, plain wo… | issue | c450 | #120 MERGED | done | none |  |
| #34 | Control page: Project groups — related projects together, plan a cros… | issue | 3da3 | none | closed | verify |  |
| #35 | Control page: Model scores — accepted, sent back, failed per model | issue | b89b | #110 MERGED | done | none |  |
| #36 | Control page: Works on a phone — check upstream PRs 596, 739 and 740 … | issue | 5ba7 | #119 MERGED | done | none |  |
| #37 | Control page: Income goal — progress toward a monthly number from a c… | issue | 3ae6 | #116 MERGED | done | none |  |
| #38 | fix: keep a slow start from failing the session and show its step (#5) | PR | 31ca | #38 MERGED | done | none |  |
| #39 | Provider endpoint unavailable retries same model forever (auto-failov… | issue | unknown | none | closed | verify |  |
| #40 | fix(server): load Storage & runners page from cached sizes | PR | 5cd2 | #40 MERGED | done | none |  |
| #41 | feat(orchestration): add send-once preview/send contracts and minimal… | PR | ecb9 | #41 MERGED | done | none |  |
| #42 | Finish Control page Send once (real split/track/progress/edit) — #32 … | issue | 5914 | none | done | none |  |
| #43 | fix(runner): harden build-daemon cleanup on session stop (#6) | PR | 6fbf | #43 MERGED | done | none |  |
| #44 | fix: queue starts during runner drains and bound chat loads (#27) | PR | 876c | #44 MERGED | done | none |  |
| #45 | feat: block may-train models on private projects (#10) | PR | 11ce | #45 MERGED | done | none |  |
| #46 | fix(factory): count every working session and open PR in the panel (#… | PR | eddc | #46 MERGED | done | none |  |
| #47 | feat(server): shared turn limit across all projects (#3) | PR | cf3a | #47 MERGED | done | none |  |
| #48 | fix(server): expire orphaned approvals when a session ends (#29) | PR | b5e0 | #48 MERGED | done | none |  |
| #49 | feat(factory): Finish and pause resumes the factory after a restart (… | PR | fd31 | #49 MERGED | done | none |  |
| #50 | Full autonomy still asks for the most common safe actions (cross-work… | issue | 780f | #79 MERGED | done | none |  |
| #51 | feat: performance mode for a 6-core laptop with 32 GB (#8) | PR | eb05 | #51 MERGED | done | none |  |
| #52 | fix: auto model failover on limits and endpoint-unavailable (#2, #39) | PR | afd2 | #52 MERGED | done | none |  |
| #53 | fix(providers): close idle OpenCode servers and resume them on the ne… | PR | f366 | #53 MERGED | done | none |  |
| #54 | feat(factory): finish and pause resumes the factory after a restart | PR | fd31 | #54 MERGED | done | none |  |
| #55 | feat(providers): ask less and recognise read-only PowerShell (#17) | PR | 9b56 | #55 MERGED | done | none |  |
| #56 | feat: one place to answer and clear factory questions (#9) | PR | afd2 | #56 MERGED | done | none |  |
| #57 | fix(providers): retry OpenCode when its shared database is busy (#16) | PR | 6a7a | #57 MERGED | done | none |  |
| #58 | Factory reports "no build provider available" while providers are con… | issue | 0f51 | #72 MERGED | done | none |  |
| #59 | feat(orchestration): finish Control page Send once end to end | PR | e9bb | #59 MERGED | done | none |  |
| #60 | fix(server): store runner events that arrive together in one transact… | PR | 35c8 | #60 MERGED | done | none |  |
| #61 | OpenCode model picker shows models ready when their sub-provider is n… | issue | b17a | #109 MERGED | done | none |  |
| #62 | 403 model-access failures classified as 'isn't signed in' (opencode a… | issue | unknown | none | closed | verify |  |
| #63 | Sign-in back-off persists after re-login when detection looks unchang… | issue | unknown | none | closed | verify |  |
| #64 | Wedged-but-alive OpenCode server is reused instead of restarted (util… | issue | ac37 | #111 MERGED | done | none |  |
| #65 | Realtime socket has no heartbeat: half-open connection never reconnec… | issue | unknown | none | closed | verify |  |
| #66 | Draining runner shown as 'not connected' / 'Runner disconnected' with… | issue | unknown | none | closed | verify |  |
| #67 | fix(providers): treat OpenCode's shared database contention as tempor… | PR | 6a7a | #67 MERGED | done | none |  |
| #68 | fix(desktop): fork update feed and mine version order | PR | 1de0 | #68 MERGED | done | none |  |
| #69 | fix(server): retry database writes when the database is busy (sweep o… | PR | 4105 | #69 MERGED | done | none |  |
| #70 | feat(providers): ask less, recognise read-only PowerShell, and gate e… | PR | 9b56 | #70 MERGED | done | none |  |
| #71 | fix(server): keep the storage meter's directory tree across restarts | PR | eb05 | #71 MERGED | done | none |  |
| #72 | fix(factory): recover from unloaded providers and name the setting in… | PR | 0f51 | #72 MERGED | done | none |  |
| #73 | fix: address CodeRabbit review of #52 endpoint failover | PR | afd2 | #73 MERGED | done | none |  |
| #74 | fix: scope OpenCode sign-in back-off to its sub-provider; stop realti… | PR | ef11 | #74 MERGED | done | none |  |
| #75 | Update comparator still offers plain official build to mine.1 installs | issue | unknown | none | closed | verify |  |
| #76 | fix(orchestration): keep a conflicted send-once part's status | PR | e9bb | #76 MERGED | done | none |  |
| #77 | fix(updates): any mine.N outranks plain of same base | PR | 1de0 | #77 MERGED | done | none |  |
| #78 | fix(web): restore socket state after a doubly-failed resync reload | PR | ef11 | #78 MERGED | done | none |  |
| #79 | feat(providers): run ordinary sibling-worktree work at Full (#50) | PR | 780f | #79 MERGED | done | none |  |
| #80 | Automatic model health checks: switch DOWN on failure, switch back UP… | issue | 59c7 | #112 MERGED | done | none |  |
| #81 | Toggle: allow open/free (may-train) models on private projects, with … | issue | 1018 | #108 MERGED | done | none |  |
| #82 | fix(runner): finish recovery after journal append failures | PR | 9500 | #82 MERGED | done | none | #69 |
| #83 | docs: competitor features survey with ranked shortlist for Romanica | PR | bac7 | #83 MERGED | done | none |  |
| #84 | Pre-compaction memory flush + staged memory distillation (top competi… | issue | 3ea8 | #126 MERGED | done | none |  |
| #85 | Verified Goal mode for interactive sessions (evidence-checked auto-co… | issue | b83d | #155 MERGED | done | none |  |
| #86 | Background commands registry (timeout→background, completion wake-up,… | issue | dac1 | #152 MERGED | done | none |  |
| #87 | In-place rewind with code/conversation split + guided partial summari… | issue | 7a79 | #159 MERGED | done | none |  |
| #88 | Cross-provider delegate_task from a coding session (structured/groupe… | issue | 2c66 | #162 MERGED | done | none |  |
| #89 | Visible Limited state + snooze / resume-at-reset for single-model ses… | issue | c41d | #141 MERGED | done | none | #80 |
| #90 | User auto-compact window + idle compaction setting | issue | 0e57 | #121 MERGED | done | none |  |
| #91 | Attach a thread/session as context (@thread) + in-session prompt jump | issue | b105 | none | closed | verify |  |
| #92 | Lazy MCP server startup + per-tool output budgets | issue | 4b11 | #143 MERGED | done | none |  |
| #93 | Per-session PR babysit watch for user-started sessions | issue | 5213 | #122 MERGED | done | none |  |
| #94 | Agents at Full can read CodeDen's database, so other projects' chats … | issue | unknown | none | closed | verify |  |
| #95 | feat(web): Control page Proof — test results, screenshots, not-checke… | PR | 29b7 | #95 MERGED | done | none |  |
| #96 | Built-in app tester: recorded browser test runs that file Proof evide… | issue | unknown | none | closed | verify |  |
| #97 | Scaling bench: measure 100-300 sessions incl. runner/provider memory … | issue | unknown | none | closed | verify |  |
| #98 | docs: fix inaccuracies in competitor features survey (post-#83 review) | PR | bac7 | #98 MERGED | done | none |  |
| #99 | Suspend idle provider sessions for every provider (generalise OpenCod… | issue | f1c5 | #163 MERGED | done | none |  |
| #100 | Global heavy-build lanes across projects + shared build caches across… | issue | a47a | none | branch, no PR | open PR |  |
| #101 | All-projects work queue: open issues, PRs and red CI from every proje… | issue | d730 | #151 MERGED | done | none |  |
| #102 | PR checks with timing: queued vs running and slowest check, in-session | issue | e225 | none | closed | verify |  |
| #103 | Project-type test harness: detected Paper/mod/launcher/web projects g… | issue | aa28 | none | done | none |  |
| #104 | Minecraft smoke harness: boot Paper/mod server from a check, file the… | issue | b01e | #140 MERGED | done | none |  |
| #105 | Factory merge gate: use .codeden/project.json checks instead of a sep… | issue | 15ee | none | done | none |  |
| #106 | Factory: split mixed issues and route builders by issue label | issue | 71c9 | none | closed | verify |  |
| #107 | Saved transcript searches with kind/date filters | issue | c47d | #156 MERGED | done | none |  |
| #108 | feat: allow open/free (may-train) models on private projects by opt-i… | PR | 1018 | #108 MERGED | done | none |  |
| #109 | fix: per-sub-provider OpenCode availability; 403 access denials are n… | PR | b17a | #109 MERGED | done | none |  |
| #110 | feat(factory): cross-project model scores on the Control page (#35) | PR | b89b | #110 MERGED | done | none |  |
| #111 | fix: restart wedged OpenCode servers, heartbeat the realtime socket, … | PR | ac37 | #111 MERGED | done | none |  |
| #112 | feat(orchestration): automatic model health checks — switch down on f… | PR | 59c7 | #112 MERGED | done | none |  |
| #113 | docs: add Phase 1 optimization measurement report | PR | 5cf3 | #113 MERGED | done | none |  |
| #114 | Session starts must not fail on slow OpenCode server-ready waits unde… | issue | c49c | none | closed | verify |  |
| #115 | feat(factory): due dates move work up the queue and warn once (#31) | PR | 799a | #115 MERGED | done | none |  |
| #116 | feat(control): income goal progress from an owner-pasted figure | PR | 3ae6 | #116 MERGED | done | none |  |
| #117 | feat(web): @thread attach + in-session prompt jump (#91) | PR | 8775 | #117 MERGED | done | none |  |
| #118 | feat(orchestration): project groups with cross-project changes (#34) | PR | 3da3 | #118 MERGED | done | none |  |
| #119 | fix(web): make the control page and factory view work on a phone (#36) | PR | 5ba7 | #119 MERGED | done | none |  |
| #120 | feat(control): daily summary across all projects (#33) | PR | c450 | #120 MERGED | done | none |  |
| #121 | feat(server): user auto-compact threshold and idle compaction | PR | 0e57 | #121 MERGED | done | none |  |
| #122 | feat(server): opt-in per-session PR watch for user sessions (#93) | PR | 5213 | #122 MERGED | done | none |  |
| #123 | "Retry is off: OpenCode is not installed" shown while OpenCode is ins… | issue | ae33 | #129 MERGED | done | none |  |
| #124 | fix(server): repair migration chain fork from #121/#122 | PR | 5213 | #124 MERGED | done | none |  |
| #125 | feat(web): @thread attach + in-session prompt jump | PR | 7bd0 | #125 MERGED | done | none |  |
| #126 | feat(server): pre-compaction memory flush + staged distillation (#84) | PR | 3ea8 | #126 MERGED | done | none |  |
| #127 | fix(runner): bound concurrent session boots with a queue (#114) | PR | cf3a | #127 MERGED | done | none |  |
| #128 | Worktree removal stalls: workspace.remove times out behind DB-busy, r… | issue | unknown | none | closed | verify |  |
| #129 | fix(providers): a failed check is not 'not installed' | PR | ae33 | #129 MERGED | done | none |  |
| #130 | Autogo merge-conflict fixing: Merge click on a conflicted PR auto-sta… | issue | unknown | none | closed | verify |  |
| #131 | Optimization #1: Break server SCC at composition root — write decompo… | issue | 85a6 | #327 MERGED | plan delivered; implementation deferred pending #132 rank | done | none |
| #132 | Optimization #2: Remove 5 grep-verified unused dependencies | issue | unknown | none | closed | verify |  |
| #133 | Optimization #3: Audit 9,511-line dev-only web mock client against re… | issue | 3658 | #252 MERGED | done | none |  |
| #134 | Optimization #3b: Dedupe handoff/review server pair and dialogs (~200… | issue | e2a2 | #245 MERGED | done | none |  |
| #135 | Optimization #4: Fix small cycles — runner, desktop, providers policy… | issue | 3c55 | #229 MERGED | cycles removed; targeted checks pass | done | none |
| #136 | Optimization #5: knip + jscpd warn-only CI ratchets with generated-co… | issue | b492 | #231 MERGED | done | none |  |
| #137 | Optimization #6: Investigate index.html preload of thread-view (326 k… | issue | 046c | #215 MERGED | done | none |  |
| #138 | Optimization #7: Sourcemap attribution of 331 kB entry, then size-lim… | issue | 1900 | #203 MERGED | done | none |  |
| #139 | Optimization #8/#9 PROTECTED (owner-gated): do not cut Drizzle snapsh… | issue | 5bc4 | #214 MERGED | done | none |  |
| #140 | feat(checks): Minecraft smoke check in .codeden/project.json (#104) | PR | b01e | #140 MERGED | done | none |  |
| #141 | feat(server): visible Limited state with snooze and resume-at-reset (… | PR | c41d | #141 MERGED | done | none | #166 |
| #142 | feat(server): extend perf bench for 100-300 session scaling baseline | PR | 010e | #142 MERGED | done | none |  |
| #143 | feat(runner): lazy MCP startup with per-tool output budgets (#92) | PR | 4b11 | #143 MERGED | done | none |  |
| #144 | feat(web): PR check timing and slowest check in-session | PR | e225 | #144 MERGED | done | none |  |
| #145 | fix(orchestration): enforce group membership on every send path, sync… | PR | 3da3 | #145 MERGED | done | none |  |
| #146 | fix(factory): deadline review fixes — Invalid Date guards, retry warn… | PR | 799a | #146 MERGED | done | none |  |
| #147 | chore(deps): remove 5 grep-verified unused dependencies | PR | d9ee | #147 MERGED | done | none |  |
| #148 | fix(server): make worktree removal bounded, decoupled and cancellable… | PR | d493 | #148 MERGED | done | none |  |
| #149 | feat(github): autogo merge-conflict fixing from the Merge click (#130) | PR | 5402 | #149 MERGED | done | none |  |
| #150 | fix(factory): canonicalize model aliases and exclude archived project… | PR | b89b | #150 MERGED | done | none |  |
| #151 | feat(github): all-projects work queue (#101) | PR | d730 | #151 MERGED | done | none |  |
| #152 | feat: background commands registry (#86) | PR | dac1 | #152 MERGED | done | none |  |
| #153 | fix(providers): guard CodeDen home at Full against short-name aliases… | PR | d59a | #153 MERGED | done | none |  |
| #154 | fix(server): address #122 post-merge review findings on the PR watch | PR | 5213 | #154 MERGED | done | none |  |
| #155 | feat(server): verified goal mode for interactive sessions | PR | b83d | #155 MERGED | done | none |  |
| #156 | feat(web): saved transcript searches | PR | c47d | #156 MERGED | done | none |  |
| #157 | feat(factory): split mixed issues and route builders by label (#649) | PR | 9475 | #157 MERGED | done | none |  |
| #158 | fix(orchestration): health switch-up resends nothing completed; stale… | PR | 59c7 | #158 MERGED | done | none |  |
| #159 | feat(sessions): in-place rewind with code/conversation split | PR | 7a79 | #159 MERGED | done | none |  |
| #160 | perf(server): CPU profile 2026-12-14 — storage report cache cuts repe… | PR | 76af | #160 MERGED | done | none |  |
| #161 | feat(browser): recorded app tests with assertions and run records | PR | 4534 | #161 MERGED | done | none |  |
| #162 | feat: cross-provider delegate_task with grouped results | PR | 2c66 | #162 MERGED | done | none |  |
| #163 | feat(providers): suspend idle sessions for every provider (#99) | PR | f1c5 | #163 MERGED | done | none |  |
| #164 | fix: background command follow-ups (#86 review) | PR | unknown | #164 MERGED | done | none | #152 |
| #165 | fix(sessions): rewind data-safety rails (#87 follow-up) | PR | 7a79 | #165 MERGED | done | none |  |
| #166 | fix(server): repair migration chain fork (cute_lizard/slimy_whirlwind) | PR | c387 | #166 MERGED | done | none |  |
| #167 | fix(sessions): selectable safety checkpoints, DESIGN wording, rewind … | PR | 7a79 | #167 MERGED | done | none |  |
| #168 | GitHub API quota exhaustion stalls sync (stale PR badges) — pace sync… | issue | 61d3 | none | closed | verify |  |
| #169 | fix(github): pace sync under quota, surface rate-limit pause (#168) | PR | 03ca | #169 MERGED | done | none |  |
| #170 | Share OpenCode servers between sessions instead of one per session | issue | unknown | none | open | pick up |  |
| #171 | Slim mode: more finished work per GB and per core | issue | unknown | none | open | pick up |  |
| #172 | Let workspaces live on another drive (Dev Drive), without folder links | issue | unknown | none | open | pick up |  |
| #173 | fix(github): pace on the binding rate-limit bucket (#168 follow-up) | PR | 03ca | #173 MERGED | done | none |  |
| #174 | fix(providers): close env-alias lookahead, samePath symmetry, may-tra… | PR | 2084 | #174 MERGED | done | none |  |
| #175 | Worktree cleanup still fails on git rev-parse timeouts under load — l… | issue | unknown | none | open | pick up |  |
| #176 | Remote agent API: scoped tokens so external agents (Claude/Codex/Chat… | issue | unknown | none | open | pick up |  |
| #177 | fix(github): bucket pacing minors (#168 follow-up) | PR | fb1c | #177 MERGED | done | none |  |
| #178 | Add a project dialog doesn't fit on a phone | issue | unknown | none | closed | verify |  |
| #179 | Support Pi.dev | issue | unknown | none | open | pick up |  |
| #180 | Design: an issue-tracker seam (so a project's issues can live outside… | issue | unknown | none | open | pick up |  |
| #181 | pnpm test fails to start on a busy machine: projects get different ma… | issue | unknown | none | closed | verify |  |
| #182 | feat(projects): permanently delete a local project folder from the si… | issue | unknown | none | closed | verify |  |
| #183 | Upstream #740: offer Photos and Files when attaching on a touch scree… | issue | unknown | none | closed | verify |  |
| #184 | feat(web): selectable and customizable themes | issue | unknown | none | open | pick up |  |
| #185 | UI translation (i18n) with Brazilian Portuguese (pt-BR) as the first … | issue | unknown | none | open | pick up |  |
| #186 | Create a new local project folder from the project picker | issue | unknown | none | open | pick up |  |
| #187 | GitLab support via GitLab CLI (glab) — first slice (upstream #609) | issue | unknown | none | open | pick up |  |
| #188 | Feature: BitBucket support (fork slice of upstream #697) | issue | unknown | none | open | pick up |  |
| #189 | Archiving a session can leave its worktree behind: every archive path… | issue | unknown | none | open | pick up |  |
| #190 | Feature: Giga-Factory (upstream #573) | issue | unknown | none | open | pick up |  |
| #191 | Feature: Gitea (and Forgejo) support for issues, PRs, checks and fact… | issue | unknown | none | open | pick up |  |
| #192 | macOS desktop unresponsive while an attached runner sustains one CPU … | issue | unknown | none | open | pick up |  |
| #193 | Gemini image generation by Google login, not API key (mirrors upstrea… | issue | unknown | none | open | pick up |  |
| #194 | Dark Factory loses replacement PR association after automatic revert … | issue | unknown | none | closed | verify |  |
| #195 | Make dark mode easier to read in bright rooms | issue | unknown | none | open | pick up |  |
| #196 | feat: configurable attachment limits and streaming file uploads | issue | unknown | none | open | pick up |  |
| #197 | Keep Antigravity CLI off by default, and ask before a repository's ag… | issue | unknown | none | open | pick up |  |
| #198 | Orchestrator and PMs on Cursor refuse CodeDen's tools because they ru… | issue | unknown | none | closed | verify |  |
| #199 | Project groups with shared skills and shared memory (upstream #596, f… | issue | unknown | none | open | pick up |  |
| #200 | Feature request: Open remote CodeDen servers in the desktop app (mirr… | issue | unknown | none | open | pick up |  |
| #201 | Per-project tech debt view: aggregate existing signals + idempotent G… | issue | unknown | none | open | pick up |  |
| #202 | fix(server): store runner events that arrive together in one transact… | issue | unknown | none | closed | verify |  |
| #203 | chore(web): attribute the entry chunk and add a size-limit ratchet (#… | PR | 1900 | #203 MERGED | done | none |  |
| #204 | Nightly end-to-end run: make the nightly e2e reliable (mirrors CodeHa… | issue | unknown | none | open | pick up |  |
| #205 | ci: add a full-history Gitleaks secret scan | issue | unknown | none | closed | verify |  |
| #206 | feat: an "Unrestricted" permission level above Full that never asks, … | issue | unknown | none | open | pick up |  |
| #207 | fix(runner): keep CodeDen responsive under streaming load (upstream #… | issue | unknown | none | open | pick up |  |
| #208 | Migrate the runner to cross-spawn 8 | issue | unknown | none | closed | verify |  |
| #209 | Harden agent CLI updates: 48-hour release wait, --ignore-scripts, nam… | issue | unknown | none | open | pick up |  |
| #210 | Evaluate upstream #696: Unrestricted permission level (overlaps #695 … | issue | unknown | none | open | pick up |  |
| #211 | feat(voice): on-demand read aloud and optional local Kokoro TTS (from… | issue | unknown | none | closed | verify |  |
| #212 | Allow the addition of routers for providers/models, such as FreeLLMAPI | issue | unknown | none | open | pick up |  |
| #213 | Codex Orchestrator stays Working after the final answer (upstream #68… | issue | unknown | none | closed | verify |  |
| #214 | docs: decision package for #139 (Drizzle snapshots and contracts sche… | PR | 5bc4 | #214 MERGED | done | none |  |
| #215 | perf(web): keep the thread view out of the entry chunk | PR | 046c | #215 MERGED | done | none |  |
| #216 | Control page: Decisions - saved once, followed by every session; a ne… | issue | unknown | none | closed | verify |  |
| #217 | Evaluate upstream #699 (tracker-neutral IssueTracker seam) against in… | issue | unknown | none | open | pick up |  |
| #218 | Desktop lifecycle hardening: quit watchdog, server start budget, runn… | issue | unknown | none | open | pick up |  |
| #219 | CI: fail when a change to the approval classifier loosens a verdict a… | issue | unknown | none | closed | verify |  |
| #220 | Docs guard: fail when a doc or comment describes behaviour that was r… | issue | unknown | none | closed | verify |  |
| #221 | Docs guard: fail when a doc or comment describes behaviour that was r… | issue | unknown | none | closed | verify |  |
| #222 | Factory preview: gate the checkout fast-forward (and app preview) beh… | issue | unknown | none | open | pick up |  |
| #223 | Remote devices can change private-runner, cleanup and branch settings… | issue | unknown | none | open | pick up |  |
| #224 | Factory Require CI: decide whether a provably absent CI policy may st… | issue | unknown | none | open | pick up |  |
| #225 | Node.js floor: require 24.5.0 for hybrid post-quantum TLS | issue | unknown | none | open | pick up |  |
| #226 | Worktree cleanup: keep user settings and open-PR worktrees, and only … | issue | unknown | none | open | pick up |  |
| #227 | Port the sibling fork's merged web UX bundle: context meter, Alt+Ente… | issue | unknown | none | open | pick up |  |
| #228 | fix(test): one sampled worker cap for every Vitest project | PR | 298a | #228 MERGED | done | none |  |
| #229 | refactor: break small import cycles in runner, desktop and providers | PR | 3c55 | #229 MERGED | done | none |  |
| #230 | fix(factory): keep the replacement PR after an automatic revert | PR | 6442 | #230 MERGED | done | none |  |
| #231 | chore(ci): add warn-only knip and jscpd debt ratchets | PR | b492 | #231 MERGED | done | none |  |
| #232 | chore(web): remove dead prompt-jump helper and its test | issue | unknown | none | open | pick up |  |
| #233 | feat(web): timestamps on a conversation's messages and turns (port of… | issue | unknown | none | closed | verify |  |
| #234 | Protected paths are compared the way the file system compares them | issue | unknown | none | closed | verify |  |
| #235 | test(web): cover the touch attach picker inputs | PR | a102 | #235 MERGED | done | none |  |
| #236 | fix(web): fit the Add project dialog on a phone | PR | 77bb | #236 MERGED | done | none |  |
| #237 | feat: project-type detection with starter checks (#103) | PR | 348f | #237 MERGED | done | none |  |
| #238 | feat(factory): run project checks in the merge gate (#105) | PR | cadf | #238 MERGED | done | none |  |
| #239 | fix(runner): give terminals the real PATH and prefer pwsh | PR | e402 | #239 MERGED | done | none |  |
| #240 | Release CI: start the desktop installers before upload, and gate real… | issue | unknown | none | open | pick up |  |
| #241 | Generic ACP agent registration: add any ACP-speaking agent as a provi… | issue | unknown | none | open | pick up |  |
| #242 | Stagger a new project's scheduled starter automations (thundering her… | issue | unknown | none | open | pick up |  |
| #243 | fix(providers): port CodeHarden read-only guards (gh write forms, log… | issue | unknown | none | open | pick up |  |
| #244 | Minecraft server toolchain: docs matrix, bounded detection and Gradle… | issue | unknown | none | open | pick up |  |

## G: Full game development pipeline

Owner's source. Session `game-toolchain` = `1281e6f2`; doc
`docs/game-toolchain.md` planned. The Roblox pipeline is Source G2, below.
Eleven groups in part 1, all covered below, plus the part-2 addendum.

### G.1 Engines and runtimes

- **Unreal Engine** — Blueprints and C++, UHT/UBT, Gameplay Ability System,
  UMG/Slate, Nanite/Lumen, packaging.
- **Unity** — C#, built-in/URP/HDRP, DOTS/ECS, Addressables, UI Toolkit,
  platform modules.
- **Godot** — GDScript, C#, GDExtension, renderers, export templates.
- **GameMaker** — GML, exports, extensions.
- **Defold** — Lua, collections, native extensions.
- **Cocos** — Cocos2d-x and Cocos Creator.
- **Roblox** — Luau, Studio, Rojo, DataStore, Marketplace, publishing;
  pipeline details in G2.
- **Custom engines** — C/C++/Rust cores, scripting layers, in-house tools.

### G.2 Rendering and graphics

- **APIs**: DirectX 12 (and 11 where needed), Vulkan, Metal, WebGPU, wgpu.
- **Shaders**: HLSL, GLSL, MSL, WGSL; DXC/FXC, glslang, SPIRV-Cross, naga.
- **Shaders, part 2**: Slang as the authoring language, Naga for WGSL
  validation and translation, RenderDoc for shader debugging and captures.
- Render graph, PBR, lighting, shadows, post-processing, upscalers,
  ray tracing.
- Platform quirks, validation layers, GPU capture workflows.

### G.3 DCC and asset formats

- **DCC**: Blender, Maya, ZBrush, Substance Painter/Designer, Houdini.
- **Interchange**: FBX, glTF/GLB, USD; KTX2/DDS textures, LODs, atlases.
- Import/export automation, round-trip validation, binary asset versioning.
- **Mocap and animation, part 2**: BlendCap, DeepMotion, Rokoko, and
  retargeting onto the engine's skeleton.

### G.4 Middleware and services

- **Physics**: Jolt, Havok.
- **Navigation**: Recast/Detour.
- **Audio**: Wwise, FMOD.
- **Services**: Epic Online Services, Steamworks, PlayFab, Photon, Nakama.
- **AI**: behavior trees and GOAP (BT-GOAP).
- SDK wrappers per engine, entitlements, offline mocks.
- **Audio production, part 2**: DAWs, Wwise/FMOD authoring, SFX libraries.

### G.5 Optimization budgets

- CPU/GPU frame budgets in milliseconds, draw calls, triangles, overdraw,
  memory arenas, streaming, pools, LOD/culling/occlusion.
- Texture and shader budgets, loading times, battery and thermals.
- Budget templates per platform, automated checks in CI, capture baselines.

### G.6 Platform specifics

- Windows, macOS, Linux/SteamOS, **Steam Deck** (Proton, Deck Verified).
- **Consoles**: PlayStation, Xbox, Nintendo Switch.
- Mobile (iOS, Android) and web (WASM/WebGPU).
- Devkits, certification (TRC/XR/TCR), storefront rules, input stacks,
  achievements, cloud saves.
- **Anti-cheat, part 2**: Easy Anti-Cheat (EAC), BattlEye, server-side
  validation.
- **Accessibility, part 2**: platform accessibility guidelines, remapping,
  subtitles and captions, colorblind modes, screen readers, difficulty
  options.
- **UI/HUD rules, part 2**: safe areas, HUD scaling, controller navigation,
  localized layout expansion.
- **Ratings compliance, part 2**: PEGI, ESRB and CERO questionnaires and
  content descriptors.

### G.7 CI tiers

- **Entry**: GitHub Actions.
- **Scale**: TeamCity, Jenkins.
- **AAA**: Horde, Incredibuild.
- Build graphs, shared caches (DDC/UBA), artifact storage, console target
  builds, signing and notarization, per-platform agents.

### G.8 Version control

- **Git with LFS** versus **Perforce Helix Core**.
- Branching models, file locking, workspace mapping, binary-artifact
  workflows.

### G.9 Testing and profiling

- Unit, integration, automation, headless smoke, gameplay automation, soak
  and performance tests, multiplayer tests.
- **Profiling**: RenderDoc, PIX, Perfetto; frame captures as CI artifacts.
- Crash reporting, telemetry, playtests.
- **Per-frame telemetry, part 2**: frame timings, hitch detection, event
  traces shipped from builds and read in Perfetto.

### G.10 AI boundaries

- Agents may: code, tools, docs, tests, pipeline glue, content iteration,
  review support.
- Human or legal sign-off: generated assets, IP and licensing,
  accreditations, console compliance, shipping decisions.
- Guardrails: asset provenance, no unlicensed assets, review gates.

### G.11 Distribution and monetization

- **Storefronts**: Steam, Epic, itch.io, GOG, consoles, App Store, Play
  Store.
- **Models**: premium, free-to-play, IAP, battle pass, ads, DLC,
  subscriptions.
- Live ops, analytics, age ratings, localization, marketing, refunds, tax.
- **Modding and Steam Workshop, part 2**: official modding SDKs, Workshop
  upload and subscriptions.
- **Live ops, part 2**: events, seasons, remote config, economy monitoring.

### G part 2: owner addendum

Part 2 adds 10 areas to G, all mapped to the same session request,
`game-toolchain` = `1281e6f2`.

| Part-2 area | G group | Anchor / status |
| --- | --- | --- |
| Anti-cheat: EAC, BattlEye, server-side validation | G.6 | Vendor SDKs; unverified |
| Audio production: DAW, Wwise, FMOD, SFX libraries | G.4 | Vendor docs; unverified |
| Mocap/animation: BlendCap, DeepMotion, Rokoko, retargeting | G.3 | Vendor docs; unverified |
| Game accessibility | G.6 | Platform guidelines; unverified |
| UI/HUD rules | G.6 | Platform guidelines; unverified |
| PEGI/ESRB/CERO compliance | G.6 | Rating-authority docs; unverified |
| Modding and Steam Workshop | G.11 | `Facepunch/Facepunch.Steamworks`; verified |
| Live ops | G.11 | `heroiclabs/nakama`; verified |
| Per-frame telemetry | G.9 | `google/perfetto`; verified |
| Shaders: Slang, Naga, RenderDoc | G.2 | `baldurk/renderdoc` verified; Slang and Naga unverified |

Count: part 1 has 11 groups, part 2 has 10 areas, so G enumerates **21
areas**, all mapped to `1281e6f2`.

## G2: Roblox pipeline

Owner's source, separate from G. Session request `roblox-toolchain` =
`a4c3f9e0`; doc `docs/roblox-toolchain.md` planned. Eleven groups, all
enumerated.

### G2.1 Luau

- Luau language and type checker (`--!strict`, luau-analyze), libraries,
  `task` scheduler, performance idioms.
- Editor tooling: luau-lsp, StyLua, Selene.

### G2.2 Rojo

- Project files, sourcemap sync into Studio, build to place files,
  `rojo serve` and `rojo build`, package and model layout.
- Anchor: `rojo-rbx/rojo` (verified).

### G2.3 Studio MCP

- Driving Studio from an agent: data model inspection, part creation,
  script execution, tool boundaries and permissions.

### G2.4 Open Cloud API

- REST endpoints for places, universes, data stores, messaging, assets,
  users and groups; API keys and OAuth; rate limits and webhooks.

### G2.5 CI

- Headless builds, TestEZ-style unit tests, Luau outside Studio, GitHub
  Actions runners, artifact upload, Open Cloud deployment of places.
- Anchors: `actions/runner` (verified), `rojo-rbx/rojo` (verified).

### G2.6 Performance gates

- MicroProfiler, developer console, FPS/memory/instance/network stats,
  per-frame budgets, automated captures and thresholds.

### G2.7 2D and character

- 2D: ScreenGui, UDim2, layouts, sprite sheets, image labels.
- Character: Humanoid, R6/R15, HumanoidDescription, custom rigs, movement.

### G2.8 Animation

- Animation Editor, clips and keyframes, IKControl, animation events,
  upload and moderation, retargeting, third-party animators.

### G2.9 Monetization and DevEx

- Game passes, developer products, Marketplace, subscriptions, Premium
  payouts, Robux pricing, DevEx eligibility and rates, revenue share,
  analytics.

### G2.10 Plugins

- Studio plugins in Luau: `plugin` API, toolbar and dock widgets,
  publishing, permissions, plugin security boundaries.

### G2.11 Security

- Server authority, remote validation, client trust boundaries,
  anti-exploit, DataStore hygiene, secret handling for Open Cloud keys,
  moderation.

## G3: 3D modeling and texturing pipeline

Owner's source, mapped to the same session request as G:
`game-toolchain` = `1281e6f2`. Execution core: Blender headless `bpy`
scripts. Ten groups, all enumerated.

### G3.1 Fixed pipeline order

1. Concept
2. Blockout
3. Sculpt
4. Retopo
5. UV
6. Bake
7. PBR
8. Rig/LOD
9. Export
10. Import
11. Optimize

The order is fixed; each stage has an exit criterion before the next starts.

### G3.2 DCC tools

- Blender (the execution core), ZBrush, Maya, Houdini, Nomad.
- Interchange between them: goZ, FBX/OBJ/USD, Houdini HDAs.

### G3.3 Retopology

- Methods by asset type: manual poly modeling, quad draw, automatic
  (ZRemesher, Quad Remesher), decimate plus cleanup, boolean and kitbash
  cleanup.
- Asset types: characters, hard-surface, environment props, vegetation,
  modular kits.

### G3.4 UV rules

- Two-channel UVs: one set for textures, a second for lightmaps or decals.
- Rules: no overlaps except mirrored seams, consistent texel density,
  padding and gutters, UDIMs for large assets.

### G3.5 Baking map set

- Maps: normal (tangent and object), AO, curvature, position, thickness, ID,
  cavity.
- Bake from high to low poly: cage and ray distance, skew, one map set per
  material.

### G3.6 PBR map sets and engine packing

- Sets: base color, metallic, roughness, normal, AO, height, emissive,
  opacity.
- Packing per engine: Unreal ORM (occlusion, roughness, metallic); Unity
  mask map; Godot glTF metallic-roughness (G roughness, B metallic) with
  occlusion separate.

### G3.7 AI texturing (external)

- Meshy, Tripo, Rodin as external services, outside the execution core.
- Reference or text prompt to texture, then review and cleanup in the DCC;
  provenance and licensing recorded.

### G3.8 Compression and VRAM

- BC7 for desktop, ASTC for mobile, BC5 for normals, ETC2 fallback.
- Mip chains, VRAM budgets per platform, streaming, atlases and texture
  arrays.

### G3.9 LOD chains

- Decimate (collapse, planar, ratio), LOD groups and screen-size
  thresholds, impostors, Nanite for dense static meshes, HLOD.

### G3.10 Execution core: Blender headless bpy

- `blender --background --python`: operators versus the data API, `bmesh`,
  scene setup, Cycles baking, glTF/FBX export, validation, logging and exit
  codes.
- Deterministic runs, one script per stage, a driver that runs the fixed
  order and stops on the first failed exit code.

## G4: Nintendo platforms

Owner's source, a platform section of G mapped to `game-toolchain` =
`1281e6f2`. Eight groups. Boundaries: the official SDK is unavailable
(NDA). This plan enumerates no custom-firmware installation, no exploit
execution, no backup loading and no use of leaked SDKs; only open homebrew
toolchains for legal homebrew development are listed.

### G4.1 Official Switch 2 and Switch 1

- Nintendo SDKs under NDA; Lotcheck certification for releases.
- Unavailable by design: no leaked SDKs, no NDA material.

### G4.2 Switch 2 homebrew

- kaiHEN, libounce, OunceVK (Vulkan), ounce-devkit.
- Unverified anchors; check each project's licence and docs before use.

### G4.3 Switch 1 homebrew

- Atmosphere (homebrew environment), libnx, devkitA64.
- libnx: service API, graphics (EGL/OpenGL, deko3d), input.

### G4.4 Wii

- libogc, devkitPPC, wiiload.
- GX graphics; Dolphin for development.

### G4.5 Wii U

- wut, powerpc-eabi-cmake, Aroma (homebrew environment), GX2.
- Cemu for development.

### G4.6 Boundaries

- No custom-firmware installation, no exploit execution, no backup
  loading, no leaked SDK.
- Homebrew only, own assets only, console terms respected.

### G4.7 Build and test

- devkitPro packages, Make and CMake, emulators (Dolphin, Cemu), hardware
  through homebrew loaders.
- CI: cross-compilers in containers; runtime tests on hardware are manual.

### G4.8 Rendering

- GX2 (Wii U), OunceVK (Switch 2), libnx GL and deko3d (Switch 1), GX
  (Wii).

## G5: Xbox platforms and cross-toolchain testing

Owner's source, a platform section of G mapped to `game-toolchain` =
`1281e6f2`. Eleven groups: ten Xbox groups and the unified testing pipeline
that spans every platform. Boundaries: the public GDK is documented;
GDKX material is NDA and is not reproduced here.

### G5.1 Hardware tiers

- Xbox One family through Series X|S; GDK targets and compatibility modes.
- Per-tier feature differences.

### G5.2 Public GDK vs NDA GDKX

- Public GDK: documented APIs and samples.
- GDKX: under NDA, unavailable here; no leaked material.

### G5.3 Dev Mode and Device Portal

- Dev Mode consoles, Device Portal, UWP sideloading for development.

### G5.4 ID@Xbox retail-as-devkit

- Claiming a retail console as a devkit through ID@Xbox, with programme
  membership.

### G5.5 Shader compiler

- ACO and xdxc; HLSL to Xbox targets; shader validation.

### G5.6 DirectStorage and compression

- DirectStorage 1.4, Zstd, GACL; GPU decompression and asset streaming.

### G5.7 Platform APIs

- GameInput, XAudio2, GameCore, XLive.

### G5.8 Per-console budgets

- CPU, GPU and memory bandwidth budgets per console tier.

### G5.9 Certification

- XR v16.7 and the Submission Validator.

### G5.10 Publishing

- Partner Center: packages, submission, flighting.

### G5.11 Unified 5-tier testing pipeline (all platforms)

1. **Fast feedback** — unit and contract tests on every change.
2. **Integration** — services and runner together.
3. **End-to-end** — the real app flow.
4. **Device-nightly** — real hardware and slow suites on a schedule.
5. **Release gate** — the full matrix before a release.

Each tier applies across E and G–G5, with its scope, runtime target, pass
criteria and platform coverage recorded.

## G6: PlayStation platforms

Owner's source, a platform section of G mapped to `game-toolchain` =
`1281e6f2`. Ten groups. Boundaries: TRC material is NDA, so only public
categories are listed; no jailbreak, payload deployment or leaked SDK is
documented.

### G6.1 Hardware tiers

- PS4, PS4 Slim, PS4 Pro; PS5, PS5 Slim, PS5 Pro.
- Per-tier features and compatibility.

### G6.2 Official SDK

- Orbis SDK under NDA; public headers only where Sony publishes them.
- No leaked SDK.

### G6.3 Dev and test kits

- Loaner dev/test kits; a retail console is not a devkit.

### G6.4 Graphics

- Vulkan GLSL to SPIR-V shader pipeline.
- PSSR upscaling and enhanced ray tracing on PS5 Pro.

### G6.5 Platform features

- DualSense, Tempest 3D audio, Activities.

### G6.6 Per-tier budgets

- CPU, GPU and memory budgets per hardware tier.

### G6.7 Certification and publishing

- TRC certification (public categories only) and Partner publishing.

### G6.8 PS4 homebrew

- Named environments: PS4SDK, GoldHEN.
- Boundary: no jailbreak or payload deployment.

### G6.9 PS5 homebrew

- Named environments: ps5-payload-sdk, Specter.
- Boundary: no jailbreak or payload deployment.

### G6.10 Boundaries

- TRC NDA, no jailbreak or payload deployment, no leaked SDK; own assets
  and legal homebrew only.

## H: Everything else (embedded and niche)

Owner's source. Session request `embedded-niche-toolchain` = `3d0431c4`;
doc `docs/embedded-niche-toolchain.md` planned. Eight groups. Boundaries: no
flashing, no pairing, no network discovery and no device-facing automation.

### H.1 Smart TVs

- Platforms: Tizen, webOS, Roku, Android TV, Fire OS + Vega, Apple TV,
  Vizio, V, Titan, TiVo.
- DRM and focus management: remote navigation, media playback, store rules.

### H.2 Routers

- OpenWrt 25.12, LuCI, UCI, SQM, WireGuard, uqmi.

### H.3 Raspberry Pi 5

- Board stack: OS image, GPIO, camera, PCIe, cooling, headless setup.

### H.4 Cameras

- ONVIF Profiles S/T/G/M/V/Q/A/C; RTSP and HTTPS streams; H.265.

### H.5 IoT

- Matter 1.5/1.6, Thread 1.4, Zigbee 4.0, Z-Wave LR, Home Assistant,
  Mosquitto.

### H.6 Niche

- 3D printing slicers and Klipper.
- PX4, ArduPilot, MAVLink.
- SDR.
- E-ink.
- ROS 2.
- ESP32 and Zephyr embedded.
- Home-lab self-hosting.

### H.7 Boundaries

- No flashing, pairing, network discovery or device-facing automation.
- Documentation and code generation only; the owner performs device
  actions.

### H.8 Testing

- Emulators and simulators, static analysis, protocol schema validation,
  golden files; no live device automation.

## I: Minecraft server pipeline

Owner's source. Session request `minecraft-toolchain`; doc
`docs/minecraft-toolchain.md` planned. Ten groups. The brief's version
numbers are recorded as claims to verify in that workstream.

### I.1 Server stack

- Purpur, Paper, Folia and Velocity.
- Roles: Paper/Purpur as the server, Folia for regionized threading,
  Velocity as the proxy.

### I.2 Plugin baseline

Fixed seven plugins, in load order:

1. LuckPerms (permissions)
2. Vault (economy and permissions bridge)
3. ViaVersion (protocol compatibility)
4. Geyser (Bedrock clients)
5. Floodgate (Bedrock authentication)
6. WorldGuard (protection)
7. WorldEdit (editing)

### I.3 Custom systems

- Anti-cheat on NMS and Netty.
- Protection and rollback.
- Vault economy.
- Chat.
- Moderation.
- GUIs.
- Player data.

### I.4 Build

- Gradle, Java 25.
- `compileOnly` against the server API.
- paperweight for the Paper toolchain.
- shadow for fat jars; reproducible builds.

### I.5 JVM tuning

- G1GC flags, heap sizing, pause targets.

### I.6 Observability

- spark profiler, logs, timings.

### I.7 Deploy

- Docker/compose.
- GitHub Actions deploy.

### I.8 Resource packs

- `pack_format`, overlays, merging, hosting.

### I.9 Version verification

- Claims in the brief: server line 26.3, Java 25, ViaVersion 5.13.0,
  resource-pack `pack_format` 97–104.
- Status: unverified. Each is checked against upstream docs in the
  `minecraft-toolchain` workstream and is either verified or marked
  unverified.

### I.10 Boundaries and testing

- Own server only; no griefing or exploit tooling, no piracy or
  authentication bypass.
- Tests: plugin unit tests, server boot smoke, config validation,
  backup/restore drill.

## I2: Minecraft hosting and autonomous testing

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791`. Eight groups.

### I2.1 Hosting API

- Birdflop/Pterodactyl API with a `ptlc_` client token.
- The token is a secret: never logged or committed.

### I2.2 Test cycle

- backup → deploy → SSE-Done → Mineflayer suite → resources/spark →
  backup.
- At most 3 retries per cycle, then stop and report.

### I2.3 Mineflayer version cap

- Mineflayer's supported version cap is bridged by ViaVersion on the
  server side.

### I2.4 Anti-cheat false positives

- Critical test: a legitimate player action must not be flagged.

### I2.5 JVM tuning for container caps

- Owner correction: the server is **6 logical cores** (the brief assumed
  4). Plan rows use the 6-core parameterisation.
- `-XX:ActiveProcessorCount=6`; GC thread counts derived from 6.
- Still at most 2 backends on 12GB.
- Exact flags: I3.1.

### I2.6 Observability

- SSE `Done` as the completion signal, spark reports, resource usage.

### I2.7 Security boundaries

- Own server only; no destructive operations outside it; rate limits
  respected; tokens are secrets.

### I2.8 Parameterisation

- 6 cores, 12GB, 2 backends; every derived JVM flag recorded with its
  calculation.

## I3: Minecraft prison, PayNow and marketing

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791`. Eight groups.

### I3.1 JVM parameterisation (6-core)

- `-XX:ActiveProcessorCount=6`, `-XX:ParallelGCThreads=3`, no LargePages.
- Supersedes the brief's 4-core assumption (see I2.5).

### I3.2 PayNow

- PayNow plugin, paynow-gui, Velocity plugin.
- Store features: subscriptions, coupons, gift cards, gifting, hosted
  store, Management API.
- Catalog model superseded by I7.2 (store tiers); the payment mechanics stay.
- Product catalog template.

### I3.3 Prison systems

- PrisonCore, Pickaxe, Gangs, PvP, BlackMarket, LegalSystem, Events,
  Seasons.

### I3.4 Economy

- Three-currency economy: sinks, faucets and balances in the prison loop.

### I3.5 Testing

- Mineflayer prison tests.
- 15-bot performance test on 6 cores.

### I3.6 Marketing (docs-only external rows)

- Discord, server lists, content, season reset.
- Docs only: no posting or messaging from the agent.

### I3.7 Boundaries

- Payments go through PayNow; no card data, stay out of PCI scope; tokens
  are secrets.
- Own server only; no griefing or exploit tooling.

### I3.8 Verification

- PayNow API versions, plugin versions and the 15-bot target are
  unverified until checked in the workstream.

## I4: Romanica worked reference profile

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791` as a worked reference profile: the owner's real server.
Eight groups.

### I4.1 Repository stack

- RomanicaClient (Fabric mod).
- RomanicaLauncher (Helios).
- RomanicaPlugin.
- romanica-backend (Workers, PayNow webhook, Discord).
- romanica-frontend.
- romanica-resourcepack.

### I4.2 Progression

- cursus-honorum: 100 ranks, 10 prestige, 8 eras.

### I4.3 Systems

- Legions.
- Denarius.
- Era Aeternitatis faction story.

### I4.4 Store rule

- Cosmetics only. **Superseded by I7.2**: the store is now the revenue
  engine.

### I4.5 Content gap

- 25 of 100 mines live; the remaining 75 are the gap.

### I4.6 Marketing and Discord

- Marketing and Discord operations, docs-only external rows.

### I4.7 Privacy

- Server IP and Discord invite are deliberately absent from plan docs;
  placeholders only (`<server-host>`, `<invite>`).

### I4.8 Verification

- Repository anchors are local to the owner's machine and unverified here;
  the live-mine count comes from the brief.

## I5: Romanica website, zero-budget and marketing

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791` as the operations appendix. Nine groups.

### I5.1 Website

- Sections: home, wiki, store, news, client, API.
- Gaps: `/help` and `/guide` currently 404.

### I5.2 Zero-dollar stack

- Free-tier stack table; only Birdflop and the domain cost money.

### I5.3 Break-even

- About 6 VIP sales per month at a 2.5% PayNow fee.

### I5.4 Wiki SEO engine

- The 15-page wiki as the SEO engine.

### I5.5 Funnel

- YouTube, TikTok, Reddit, server lists and voting, Discord.
- Discord bot commands and weekly events.

### I5.6 Affiliates

- Zero-dollar affiliate deals.

### I5.7 Development priorities

- P0 store-GUI fix → wiki → mines 26–100 configs → prestige → faction
  story → website store → email routing.

### I5.8 90-day plan

- Phased plan across the priorities above.

### I5.9 Verification

- Costs, fee, break-even and site sections are unverified until checked;
  privacy placeholders only.

## I6: Romanica operations

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791` as the operations appendix. Nine groups.

### I6.1 EULA audit

- Cosmetics and convenience versus power.
- The cape rule.
- **Superseded by I7.3** (the revised EULA stance).

### I6.2 Retention

- D1/D7/D30 tracker plus weekly actions.

### I6.3 Onboarding

- First-30-minutes funnel.
- Tutorial quest, welcome kit, free first rankup.

### I6.4 Revenue dashboard and break-even

- PayNow revenue dashboard Worker pattern.
- About $26/month break-even model.

### I6.5 Competitive positioning

- Anti pay-to-win stance, EV math.
- **Superseded by I7.1 and I7.3** (OP Prison pivot).

### I6.6 Reliability

- Scenarios: OOM, disk, network, restart.
- Resources polling with Discord alerts.

### I6.7 Content treadmill

- Publishing cadences.

### I6.8 Prison26 reference

- Prison26 as the open-source reference.

### I6.9 Today plan and roadmap

- The 5-hour today plan and the 90-day roadmap.

## I7: Owner positioning pivot (OP Prison)

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791`. Dated 2026-12-16. Seven groups. It supersedes the anti-P2W
positioning and the cosmetics-only EULA reading of I3, I4 and I6; those rows
stay and are marked superseded, not deleted.

### I7.1 Positioning pivot

- Romanica moves from Classic/anti-P2W to **OP Prison**.
- What changes (store, marketing) and what stays (server stack, progression).

### I7.2 Store tiers (revenue engine)

- **Tier 1**: OP pickaxe enchants and bundles, including the **God Bundle**
  anchor.
- **Tier 2**: auto-miners and drones.
- **Tier 3**: multipliers, boosters, token and gem packs.
- **Tier 4**: quality of life.
- **Tier 5**: cosmetics.
- **Tier 6**: subscriptions, including the **Full OP Monthly** anchor.
- **Tier 7**: event-limited.

### I7.3 EULA stance (revised)

- Grey-zone items are permitted **only** under the
  convenience-not-exclusivity mitigation: everything purchasable is also
  earnable through gameplay, more slowly.
- Takedown and listing risk is recorded as **owner-accepted**.

### I7.4 Marketing pivot

- Market under the "OP Prison" category with OP content angles.

### I7.5 Revenue projections

- Revenue scenarios are labelled **projections**, not measured results.

### I7.6 Superseded rows

- I3.2 store catalog model → I7.2.
- I4.4 cosmetics-only store rule → I7.2.
- I6.1 EULA audit → I7.3.
- I6.5 anti pay-to-win positioning → I7.1 and I7.3.

### I7.7 Verification and boundaries

- The mitigation and the risk acceptance are owner decisions, not legal
  advice; they are marked unverified until the owner confirms.
- Projections are unverified until revenue is measured.

## I8: Romanica tools and gaps

Owner's source. The automation layer maps to `minecraft-toolchain` =
`de185791`; I8.10 maps to `web-toolchain` = `665c515e`. Ten groups.

### I8.1 Ashlar MCP

- Ashlar MCP on live Paper: 9 tools.
- Tool count and names are unverified until listed.

### I8.2 Pterodactyl MCP wrapper

- Wrapper tools, including console over SSE and backups.

### I8.3 PayNow MCP wrapper

- Products, coupons, orders, subscriptions, gift cards, revenue.

### I8.4 Mineflayer MCP and testbench

- Mineflayer MCP and testbench with fixed assertions.

### I8.5 Compile-and-fix loop

- At most 15 iterations.

### I8.6 Skill files

- plugin-dev, mine-config, enchant-dev, deploy, test, paynow, marketing,
  season-reset, troubleshoot.
- Plan-before-code pipeline.

### I8.7 Multi-agent router

- Router pattern mapped to CodeDen's PM/orchestrator.

### I8.8 Server data as authority

- The server's data is the source of truth; tools read it, they do not
  invent it.

### I8.9 Safety invariants

- `dry_run`, backup-first, rate limits, state snapshot.

### I8.10 Generic local-stdio MCP preset (web)

- Web-toolchain mechanics for a generic local-stdio MCP preset, mapped to
  `web-toolchain` = `665c515e`.

## J: Competitive gaps

Owner's source. Three new session requests: `competitive-ide-mcp`,
`competitive-extensibility`, `competitive-reach` (ids not given). Eight
groups. The brief is compared against other products, so every claim is
audited for equivalence before it becomes work.

### J.1 T3 Code

- Native mobile, hosted relay, SSH, multi-forge, file browser, MCP server,
  plan UI, mid-thread switching, thread lifecycle, composer, inline
  comments, branch compare, push hooks, usage limits, accounts, provider
  instances, background service, stacked PRs, headless, metrics.

### J.2 Codex

- Cloud, IDE, mobile, Slack, MCP client, goal mode, appshots, OS
  sandboxing, multi-agent v2, SDK, auto-review, TOML config.

### J.3 Claude Code

- Subagents, hooks, checkpoints and rewind UI, skills and marketplace,
  plugins, agent teams, slash commands, IDE, web, mobile push, permissions.

### J.4 Hermes

- Persistent memory, cron, messaging gateways, self-skills, kanban, local
  models, browser, search, vision, LSP, rollback, ACP, IDE, delegate_task,
  TTS.

### J.5 Cross-cutting priorities

| Priority | Scope | Candidate session |
| --- | --- | --- |
| P0 | IDE, MCP, mobile | `competitive-ide-mcp` |
| P1 | Skills/marketplace, multi-forge, ACP, hooks | `competitive-extensibility` |
| P2 | Subagents, memory, local models, cloud | `competitive-reach` (proposed) |
| P3 | Messaging, LSP, diagnostics, search/vision | `competitive-reach` |

### J.6 Stale claims: equivalence audit first

The brief is stale in places. Before planning, check the fork:

- MCP: fork issue #92, and MCP support exists in the runner.
- ACP client: `packages/providers/src/acp`.
- delegate_task: #162.
- Goal mode: #85.
- Rewind: #87.
- Attach: thread attach.
- Forge agents: Gitea/GitLab/Bitbucket work in flight.

### J.7 Session mapping

- `competitive-ide-mcp` `a7dfce87`: P0.
- `competitive-extensibility` `9afe623b`: P1.
- `competitive-reach` `1a2e5349`: P2 and P3.

### J.8 Verification

- Competitor claims are unverified against their live docs; the fork-side
  equivalence audit comes first.
- Session ids are the ones given for J2's deltas.

## J2: Competitive deep-dive

Owner's source, a sub-source of J. Delta sessions: `a7dfce87` (IDE/MCP),
`9afe623b` (subagents, memory, playbooks, scans), `1a2e5349` (DX/UX and
distribution). Ten groups.

### J2.1 Zed

- ACP v2 client and server, terminal threads, per-hunk, follow mode,
  profiles, per-tool permissions, registry.

### J2.2 Kilo

- Native, custom and parallel subagents, Swarm, Agent Manager, memory bank,
  local review, multi-model.

### J2.3 OpenCode

- Code Mode, MCP marketplace, plugins, custom agents, skills and slash
  commands, permission rules, undo, `/init`, `@refs`.

### J2.4 Devin

- Knowledge base, playbooks, standalone review, code scans with SARIF,
  oncall, automations, Slack/Linear/Jira, handoff, bots, VMs, API,
  DeepWiki.

### J2.5 Cursor and Windsurf

- Autocomplete, inline edit, indexing, hooks, fast context, rules.

### J2.6 Cline

- MCP marketplace, on-the-fly tools, checkpoints, per-action auto-approve,
  CLI, JetBrains, SDK, `.clinerules`, bring-your-own models.

### J2.7 Aider

- Watch mode, polyglot benchmarks.

### J2.8 Cross-cutting matrix

| Priority | Scope |
| --- | --- |
| P0 | ACPv2, MCP, subagents, per-tool permissions, project rules, per-hunk, hooks, CLI, IDE, mobile |
| P1 | Parity tier |
| P2 | Differentiation |
| P3 | Moonshots |

### J2.9 Subagent architecture (keystone)

- The subagent-architecture decision is the keystone for the P0 and P2 rows.

### J2.10 Sessions and stale claims

- IDE/MCP deltas → `a7dfce87`.
- Subagents, memory, playbooks, scans → `9afe623b`.
- DX/UX and distribution deltas → `1a2e5349`.
- Already shipped in the fork, so audit before planning: ACP client, MCP,
  delegate_task, rewind, attach.

## K: Every connection CodeDen is missing

Owner's source. Sessions: `model-provider-layer` (new, id not given) for the
direct provider layer, converging with the #687 router session `97f15ef7`;
IDE/MCP preset catalogue → `a7dfce87`; reach/forge/tracker/CI/messaging/cloud
rows → `1a2e5349`; security/compliance classification → `9afe623b`.
Sixteen groups.

### K.1 Model providers (direct layer)

- OpenAI, Anthropic, Gemini, xAI, Mistral, DeepSeek, OpenRouter, Bedrock,
  Vertex, Azure Foundry.
- Subscriptions: Copilot, ChatGPT, AI Ultra.
- Local: Ollama, LM Studio.
- Serving: vLLM, llama.cpp, SGLang.
- Hosted inference providers, custom OpenAI-compatible endpoints, and the
  Models.dev catalog.
- Converges with the #687 provider routers (`97f15ef7`).

### K.2 MCP server catalog

- MCP servers by category, as presets.

### K.3 Forges

- Forges including Perforce, stacked PRs and Actions triggers.

### K.4 Trackers

- Linear, Jira, Asana, Notion, Trello.

### K.5 CI/CD connections

- CI/CD providers and their connection shapes.

### K.6 Messaging

- Slack, Teams, Discord, Telegram, iMessage, email, push.

### K.7 IDEs

- IDEs including Neovim, Xcode and Sublime.

### K.8 Cloud, database, observability

- Cloud, database and observability connections.

### K.9 Design and docs

- Design and documentation connections.

### K.10 Protocols

- ACPv2, MCP, OpenAPI, webhooks, gRPC.

### K.11 Security and compliance

- SSO, RBAC, audit, secrets, sandbox, egress, signing.

### K.12 Local models

- Local model runtimes and discovery.

### K.13 Agent-to-agent

- Agent-to-agent connections.

### K.14 Local development tooling

- LSP, tree-sitter, test runners, linters, package managers, Docker, Nix.

### K.15 Connection hub

- The connection-hub architecture diagram: one hub, many connectors, one
  credential model.

### K.16 Build priority

| Tier | Scope (proposed) |
| --- | --- |
| P0 | Direct model providers, MCP catalog, IDE presets, security primitives |
| P1 | Forges, trackers, CI/CD |
| P2 | Messaging, cloud/DB/observability, design/docs |
| P3 | Agent-to-agent, extended local tooling |

The tiers are a proposal; the brief's own P0–P3 assignment is unverified.

## L: Everything else, remaining gaps

Owner's source. Sessions: Layer 3 (context and memory), memory, cache,
evals, security detail, orchestration and analytics → `9afe623b`; rules,
onboarding and feedback UX → `1a2e5349`; cache visibility and model
routing → `8f87733e`; testing-infrastructure classification → `ce4963af`.
Fifteen groups.

### L.1 Context engineering

- Semantic index, tree-sitter repo map, call graph, change-aware test
  selection, JIT assembly, hybrid search, incremental and shared index,
  SCIP, multi-repo.

### L.2 Persistent memory systems

- Auto-capture, compressed facts, three-stream recall, token-budgeted
  injection, SQLite FTS5 + vector, local embeddings, knowledge graph, ADR,
  governance, scoped memory.

### L.3 Prompt caching and cost

- Cache visibility, TTL, stable prefix, per-task cost, budget alerts,
  model routing, tool search.

### L.4 Evals

- Harbor plus custom sets, transcript grading, A/B, regression alerts.

### L.5 Security architecture

- SAST, SCA, pinning, package gates, secret scan, egress, filesystem
  scoping, command allowlists, split trust, microVM, OS sandbox, audit,
  risk scoring, policy-as-code, red-teaming.
- Detection: prompt injection, PII, excessive agency.
- Supply chain: SBOM, licence.

### L.6 Orchestration, advanced

- DAG, hierarchy, job schema, ephemeral workspaces, tool gateway, CI agent
  lane, selective review, specialization, merge resolution, health,
  work-stealing.

### L.7 Testing infrastructure

- The testing-infra rows, classified under `ce4963af`.

### L.8 Config and rules

- AGENTS.md hierarchy, inheritance, conflicts, templates.

### L.9 Feedback loops

- Feedback capture and its loop back into the plan.

### L.10 Onboarding UX

- Wizard, templates, command palette, notification centre, activity feed.

### L.11 Analytics

- Dashboards, ROI, export.

### L.12 Protocols

- The protocol summary across the plan (ACPv2, MCP, OpenAPI, webhooks,
  gRPC).

### L.13 Stack priority

- The P0–P3 stack.

### L.14 Five-layer meta-architecture

| Layer | Role |
| --- | --- |
| 1 | Product surface |
| 2 | Agent runtime |
| 3 | Context and memory (highest leverage) |
| 4 | Platform and integrations |
| 5 | Operations and fleet |

### L.15 Equivalence caveats

- The brief's claims predate shipped work: #84 (memory flush), #92 (MCP),
  the classifier, and the factory budget work. Audit before planning.

## Completeness appendix

The acceptance bar is a count per source; `{n}/{total}` means rows enumerated over the rows the brief names.

| Source | Enumerated | Brief total | Note |
| --- | --- | --- | --- |
| A | 22 (+20 linked) | 22 | brief snapshot 22; live gh shows 24 (#772, #773 newer) |
| B | 15 open (+4 linked) | 14 | brief says 14, gh shows 15; 415 exist in all |
| C | 198 | 198 | 19 with a possible fork port (title match); live open: 4 per paste, 5 at generation (#235 newer) |
| D | 41 | 41 | 22 ta1kun PRs (14 merge-confirmed ports) + 14 commit-level ports + 5 named fixes |
| D2 | 31 | 31 | ryanthabot open issues from the owner's paste |
| E | 19 | 19 | #176 + 7 providers + 7 provider-expansion items + 4 toolchains |
| F | 244 | 244 | every number found across issues and PRs |
| G | 75 | 75 | G 21 + G2 11 + G3 10 + G4 8 + G5 15 + G6 10 |
| H | 8 | 8 | H.1–H.8 |
| I | 69 | 69 | I 10 + I2 8 + I3 8 + I4 8 + I5 9 + I6 9 + I7 7 + I8 10 |
| J | 8 | 8 | J.1–J.8; P0–P3 mapped to three sessions |
| J2 | 10 | 10 | J2.1–J2.10; delta sessions `a7dfce87`, `9afe623b`, `1a2e5349` |
| K | 16 | 16 | K.1–K.16; priority tiers are a proposal |
| L | 15 | 15 | L.1–L.15; Layer 3 is the highest-leverage layer |

## Unverified register

| Row | Status | Reason | How to settle |
| --- | --- | --- | --- |
| A, B, C, D, F: counts | live | Enumerated from gh at generation time; issue and PR states move | Re-run the fetch and regenerate |
| D2 ryanthabot list (31 open, 23 active) | unverified | The owner's paste is the only source; the repo list was fetched, but the "23 active" split is not marked per row | Owner marks the active ones, or activity is derived from updatedAt |
| C open list | unverified | The owner's paste says 4 open (#232 #225 #100 #72); live gh shows 5 (#235 newer) | Re-run gh and reconcile |
| workKey in every row | partial | The session map from the original brief is not in this session; only the branch suffix is known | Provide the session map |
| Proprietary middleware and tools (Havok, Wwise, FMOD, PIX, Perforce, Incredibuild, TeamCity, console SDKs) | unverified | No public repository anchor | Vendor documentation and SDK access |
| Game engine internal details | unverified | Engine repos are access-restricted or closed | Engine licences and devkits |
| G part-2 vendor tools (EAC, BattlEye, DAWs, BlendCap, DeepMotion, Rokoko, Slang/Naga, rating authorities) | unverified | Closed source or vendor-hosted; network checks blocked in this session | Vendor documentation and SDK access |
| Roblox session id | resolved | `a4c3f9e0`, given by the owner | None |
| G2 vendor anchors (Studio MCP, Open Cloud, MicroProfiler, DevEx, plugins) | unverified | Roblox docs are hosted at create.roblox.com, not GitHub; network checks were blocked in this session | Roblox documentation and Open Cloud keys |
| G3 vendor tools (ZBrush, Maya, Houdini, Nomad) and AI texturing (Meshy, Tripo, Rodin) | unverified | Closed source or external services; no public repository anchor | Vendor documentation and accounts |
| G4 Nintendo official SDK | unavailable | NDA; not used | Never; stay on open homebrew toolchains |
| G4 homebrew anchors (kaiHEN, libounce, OunceVK, ounce-devkit, Atmosphere, libnx, wut, Aroma, GX2, libogc) | unverified | Not resolved in this session (network checks blocked) | Resolve each project on GitHub and record licences |
| G5 GDKX and Xbox tooling | unavailable / unverified | GDKX is NDA; DirectStorage, xdxc and XR docs are vendor-hosted | Public GDK docs and Partner Center access |
| G6 Orbis SDK and TRC | unavailable | NDA; only public categories are listed | Partner programme access |
| G6 homebrew anchors (PS4SDK, GoldHEN, ps5-payload-sdk, Specter) | unverified | Not resolved in this session (network checks blocked) | Resolve each project on GitHub and record licences |
| H vendor and device anchors (TV platforms, OpenWrt, ONVIF, Matter, PX4, ROS 2, ESP32, Zephyr) | unverified | Vendor/device documentation, not repository paths; network checks blocked | Resolve each project's docs and record versions |
| H device automation | out of scope | Boundary: no flashing, pairing, discovery or device-facing automation | Owner performs device actions |
| I version claims (26.3, Java 25, ViaVersion 5.13.0, pack_format 97–104) | unverified | Brief values not yet checked against upstream | Verify in the `minecraft-toolchain` workstream or mark unverified |
| I plugin anchors (Purpur, Paper, Folia, Velocity, LuckPerms, Vault, ViaVersion, Geyser, Floodgate, WorldGuard, WorldEdit, spark) | unverified | Not resolved in this session (network checks blocked) | Resolve each project on GitHub and record versions |
| I2 capacity assumptions (12GB, 2 backends) | unverified | Brief parameters; the owner has corrected cores to 6 | Measure on the actual container and record the result |
| I3 PayNow API and plugin versions, 15-bot target | unverified | Not checked in this session | Verify against PayNow docs and a measured run |
| I3 marketing channels (Discord, server lists, content) | external | Outward-facing; docs-only rows | Owner runs any posting |
| I4 repository anchors | unverified | Local repos on the owner's machine | Map each repo when the session has access |
| I4 live-mine count (25/100) | unverified | From the brief only | Recount against the server |
| I4 server IP and invite | excluded | Privacy rule: never in plan docs | Keep placeholders only |
| I5 costs, PayNow fee and break-even | unverified | Brief figures, no invoice or fee sheet checked | Recompute from the actual bills and fee |
| I5 website sections and 404 gaps | unverified | Not checked against the live site | Walk the site and record each route |
| I6 EULA reading | unverified | Not legal advice; the owner decides | Check with Mojang/Microsoft terms and the owner |
| I6 retention, break-even and reliability figures | unverified | Brief figures, not measured | Instrument the server and recompute |
| I6 Prison26 anchor | unverified | Not resolved in this session | Confirm the repository and licence |
| I7 store tiers, mitigation and takedown risk | owner-accepted | The mitigation is convenience-not-exclusivity (everything is earnable, slower); risk acceptance is the owner's, not legal advice | Owner confirms; check store and platform terms |
| I7 revenue scenarios | unverified | Labelled projections, not measured | Measure revenue after launch |
| I8 MCP tool counts and skill files | unverified | From the brief; tools not listed in this session | List each MCP server's tools and diff against the brief |
| J competitor claims | unverified | Brief may be stale versus the competitors and the fork | Equivalence audit first: check the fork (#92, ACP, #162, #85, #87, attach, forge) then the competitor docs |
| J2 competitor claims | unverified | Same stale-claim risk; ACP client, MCP, delegate_task, rewind and attach already shipped | Equivalence audit first, then plan per delta session |
| K provider and connection list | unverified | From the brief; endpoints and SDKs not checked | Verify each connector against its vendor API |
| K priority tiers | proposed | The brief's own P0–P3 assignment was not delivered | Owner confirms the tiers |
| L claims (context, memory, cache, evals, security, orchestration) | unverified | Brief claims predate shipped #84, #92, the classifier and factory-budget work | Equivalence audit before planning |

## GitHub enumeration

Resolved in one GraphQL query against GitHub (`gh api graphql`) as
`MylesThePro1`. `verified` means the repository resolved; `unverified` rows
are listed underneath with a reason.

| Source | Item | Anchor | Status |
| --- | --- | --- | --- |
| G.1 | Unity | `Unity-Technologies/UnityCsReference` | verified |
| G.1 | Godot | `godotengine/godot` | verified |
| G.1 | Defold | `defold/defold` | verified |
| G.1 | Cocos | `cocos/cocos-engine`, `cocos2d/cocos2d-x` | verified |
| G.1 | Roblox tooling | `rojo-rbx/rojo` | verified |
| G.1 | Custom engines, example | `bevyengine/bevy` | verified |
| G.2 | WebGPU spec | `gpuweb/gpuweb` | verified |
| G.2 | wgpu | `gfx-rs/wgpu` | verified |
| G.2 | Vulkan samples | `KhronosGroup/Vulkan-Samples` | verified |
| G.2 | DirectX samples | `microsoft/DirectX-Graphics-Samples` | verified |
| G.3 | Blender | `blender/blender` | verified |
| G.3 | glTF | `KhronosGroup/glTF` | verified |
| G.3 | USD | `PixarAnimationStudios/OpenUSD` | verified |
| G.3 | FBX and other import | `assimp/assimp` | verified |
| G.3 | KTX2 | `KhronosGroup/KTX-Software` | verified |
| G.4 | Jolt | `jrouwe/JoltPhysics` | verified |
| G.4 | Recast | `recastnavigation/recastnavigation` | verified |
| G.4 | Nakama | `heroiclabs/nakama` | verified |
| G.4 | Steamworks | `Facepunch/Facepunch.Steamworks`, `rlabrecque/Steamworks.NET` | verified |
| G.4 | Behavior trees | `BehaviorTree/BehaviorTree.CPP` | verified |
| G.7 | GitHub Actions runner | `actions/runner` | verified |
| G.7 | Jenkins | `jenkinsci/jenkins` | verified |
| G.8 | Git LFS | `git-lfs/git-lfs` | verified |
| G.9 | RenderDoc | `baldurk/renderdoc` | verified |
| G.9 | Perfetto | `google/perfetto` | verified |
| G.11 | itch.io uploader | `itchio/butler` | verified |
| E-web | Figma API | `figma/rest-api-spec` | verified |
| E-web | DTCG | `design-tokens/community-group` | verified |
| E-web | Style Dictionary | `style-dictionary/style-dictionary` | verified |
| E-linux | Kernel | `torvalds/linux` | verified |
| E-linux | eBPF | `libbpf/libbpf` | verified |
| E-linux | io_uring | `axboe/liburing` | verified |
| E-linux | seccomp | `seccomp/libseccomp` | verified |
| E-linux | TUI | `ratatui/ratatui` | verified |
| E-linux | Virtualization | `qemu/qemu` | verified |
| E-linux | i18n | `unicode-org/icu` | verified |
| E-android | Build | `gradle/gradle` | verified |
| E-android | Language | `JetBrains/kotlin` | verified |
| E-xtool | xtool | `xtool-org/xtool` | verified |
| E-xtool | Swift | `swiftlang/swift` | verified |

Unverified anchors:

- Unreal Engine: `EpicGames/UnrealEngine` is access-restricted (404 without
  Epic organisation membership).
- raylib: the project is `raysan5/raylib`, not `raylib/raylib`; not rechecked.
- Wayland: the project is hosted on freedesktop GitLab, not GitHub.
- Havok, Wwise, FMOD, PIX, Perforce, Incredibuild, TeamCity, PlayFab: closed
  source; vendor documentation and SDKs only.
- Console SDKs (PlayStation, Xbox, Switch): NDA.

## Changelog

- Authored the A–I frame from live enumeration: A upstream issues, B upstream PRs, C CodeHarden, D ta1kun ports, E owner items, F fork issues, plus G/H/I.
- G/H/I keep their earlier enumerations: G with G2–G6, H, and I with I2–I6.
- Added I7, the 2026-12-16 OP Prison positioning pivot, which supersedes the anti-P2W and cosmetics-only rows of I3, I4 and I6 (marked, not deleted).
- Added I8, the Romanica tools/gaps automation layer (Ashlar, Pterodactyl, PayNow, Mineflayer, compile loop, skills, router, authority, safety invariants) plus the generic local-stdio MCP preset mechanics under web.
- Added J, the competitive gaps brief, with the P0–P3 priority mapping to three new sessions and the equivalence-audit-first note.
- Added J2, the competitive deep-dive (Zed, Kilo, OpenCode, Devin, Cursor/Windsurf, Cline, Aider, the matrix, the subagent keystone) with its three delta sessions.
- Owner directive "plan literally everything": added F0 (early reliability program, PRs #19–#83), the constraints and directives section, CodeHarden classes, ta1kun commit-level ports, the provider-expansion sessions, and the F program index.
- Added K, the every-connection brief (model providers, MCP, forges, trackers, CI/CD, messaging, IDEs, cloud/DB/observability, design/docs, protocols, security, local models, agent-to-agent, local tooling, the hub) with a proposed P0–P3 tiering.
- Added L, the remaining-gaps brief (context engineering, memory, caching/cost, evals, security architecture, advanced orchestration, testing infra, rules, feedback, onboarding, analytics, protocols, stack priority, the five-layer meta-architecture) with the equivalence caveats.
- Refreshed Source A to the live snapshot: added #756, #759, #763, #765 and #771 with owner mappings, and noted the upstream closures (#695, #732, #737, #738, #752).
- Recorded the current ryanthabot fork list under D2 (31 rows) and the live CodeHarden open issues under C (5 rows), with classes per row.
