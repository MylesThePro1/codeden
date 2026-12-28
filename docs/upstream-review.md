# Upstream Review: leonvanzyl/codeden open PRs and Issues

This document records the review decision for every open pull request and open issue in the official repository `leonvanzyl/codeden`. The fork is `MylesThePro1/codeden`.

## Decisions Legend
- **TAKE**: Port the change to the fork on a new branch (credit the author). Run biome, typechecks and tests, then merge.
- **ALREADY HAS**: The fork already has this change (on some branch).
- **SKIP**: Do not port; not beneficial, risky, or fork-specific.

---

## Open Pull Requests (24 total)

| PR # | Title | Author | Decision | Reason |
|------|-------|--------|----------|--------|
| 808 | fix(server): read git's messages in English on every computer | ta1kun | PORTED | Ported to fork (author credited via cherry-pick); fixes git message locale issue |
| 804 | fix(web): keep the chat visible above a phone's keyboard | ta1kun | PORTED | Ported to fork (author credited); phone keyboard UX fix |
| 799 | fix(server): link the pull requests agents open themselves | ta1kun | TAKE | Links PRs agents open; clear benefit, low risk |
| 797 | fix(web): give the projects the height of the phone menu | ta1kun | QUEUED | Entangled with an upstream sidebar refactor the fork doesn't share; needs a manual re-implementation on the fork's phone menu, with visual verification |
| 795 | test: give each test run its own temp folder and remove it on exit | leonvanzyl | PORTED | Ported to fork (author credited); maintainer test isolation fix |
| 794 | feat(web): open a project on its project manager | ta1kun | TAKE | Project switching feature; generally safe |
| 787 | feat(providers): refuse a run-time path once at Unrestricted before asking | ta1kun | QUEUED | Conflicts with the fork's diverged risk classifier (fork added fullAllows/fullApproves ranking); security-sensitive, needs a deliberate manual port |
| 785 | feat(factory): add factory defaults, project onboarding and a configurable daily merge limit | c0d3x27 | TAKE | Factory defaults and onboarding; beneficial |
| 784 | fix(opencode): use registered MCP tool names and recover literal calls | c0d3x27 | QUEUED | Conflicts across 5 files of the fork's reworked OpenCode stack (routers, shared servers); needs re-implementation on the fork's design |
| 783 | feat: add a project switch for clean agent sessions | ta1kun | TAKE | Clean agent sessions; good UX improvement |
| 782 | feat: phone notifications through ntfy or Gotify | ta1kun | TAKE | Notification feature; generally safe |
| 779 | feat(web): stop the running turn with Esc | ta1kun | PORTED | Ported to fork (author credited); composer Esc handling landed cleanly, fork's header layout kept |
| 778 | feat(web): show how full the context is in every chat's header | ta1kun | TAKE | Context meter; UI improvement |
| 775 | feat(server): tell every agent to edit with its file tool and literal paths | ta1kun | PORTED | Ported to fork (author credited); trivial import merge |
| 770 | fix(opencode): run utility one-shots in a temporary session | c0d3x27 | QUEUED | Upstream and fork rewrote one-shot.ts differently (temporary sessions vs the fork's shared server); the fix's essence needs re-implementation on the fork's shared-server design |
| 769 | feat(factory): add native Dark Factory discovery and autonomous local improvement | c0d3x27 | TAKE | Factory discovery; beneficial |
| 768 | feat(factory): run the Software Factory natively on local Git repositories | c0d3x27 | TAKE | Factory on Git repos; beneficial |
| 767 | feat(projects): add a native local Git and issue-tracking foundation | c0d3x27 | TAKE | Local Git/issue foundation; beneficial |
| 766 | feat(server): per-project switch to let agents run Unrestricted | ta1kun | TAKE | Per-project Unrestricted; security-sensitive, review diff |
| 764 | fix(providers): stop inline-script false positives on CodeDen's home | ta1kun | QUEUED | Reorganises the same classifier functions the fork already reworked (fork has #763's round); classifier-sensitive, needs a deliberate manual port |
| 755 | feat: add pluggable repo providers and full Gitea support | unimonkey1994 | SKIP | Fork-only Gitea/Forgejo support; design decision pending (see DESIGN.md) |
| 731 | feat(voice): on-demand read aloud and native local Kokoro TTS | c0d3x27 | TAKE | TTS feature; generally safe |
| 727 | feat(projects): let users permanently delete a local project folder from the sidebar | c0d3x27 | TAKE | Project deletion; beneficial |
| 699 | refactor(server): move GitHub Issues behind a tracker-neutral IssueTracker seam | croakingtoad | TAKE | Tracker-neutral seam; beneficial refactor |

---

## Open Issues (24 total)

| Issue # | Title | Author | Decision | Reason |
|---------|-------|--------|----------|--------|
| 807 | Local merges give a generic error when git doesn't speak English | ta1kun | TAKE | Related to PR #808; git locale error fix |
| 803 | Phone keyboard pushes the chat off the screen and leaves an empty gap (Chrome on Android) | ta1kun | TAKE | Related to PR #804; phone keyboard UX |
| 798 | Pull requests agents open with `gh pr create` never reach the inbox | ta1kun | TAKE | Related to PR #799; PR linking fix |
| 796 | The project list is squeezed in the phone menu | ta1kun | TAKE | Related to PR #797; phone menu height |
| 793 | Open a project on its project manager, with Sessions as the second tab | ta1kun | TAKE | Related to PR #794; project switching |
| 786 | Unrestricted: refuse a path only known at run time once, instead of waiting for the user | ta1kun | TAKE | Related to PR #787; unrestricted path |
| 781 | Project switch to start agent sessions without personal hooks and plugins | ta1kun | TAKE | Clean session start; good UX |
| 780 | Phone notifications when an agent needs you (ntfy) | ta1kun | TAKE | Related to PR #782; notifications |
| 777 | Esc should stop the running turn | ta1kun | TAKE | Related to PR #779; Esc key |
| 776 | Show how full the context is in every chat's header | ta1kun | TAKE | Related to PR #778; context meter |
| 774 | Agents stop for approval on inline edit scripts and variable-path writes | ta1kun | TAKE | Related to PR #775; agent edit approval |
| 773 | PM sessions can't clean up their own worktrees — disk fills up over time | ogungbadeshalom | SKIP | Worktree cleanup design decision; needs maintainer discussion |
| 772 | feat(providers): Gemini CLI adapter over ACP | MylesThePro1 | ALREADY HAS | Already implemented in fork (see capy-device branch etc.) |
| 771 | Let a project run teardown commands and declare disposable ignored files, so worktrees with a generated .env are released on archive | dan-northpeak | TAKE | Teardown commands and .env disposal; beneficial |
| 765 | Per-project switch to let agent-started sessions run Unrestricted (off by default) | ta1kun | TAKE | Related to PR #766; Unrestricted switch |
| 763 | Risk classifier: inline scripts with JSDoc `/**` or `../` imports ask at every level | ta1kun | TAKE | Risk classifier improvement; low risk |
| 759 | Process hangs with high CPU/RAM usage with `npx codeden` in WSL | dan-northpeak | SKIP | CPU/RAM hang issue; complex debugging needed, not a simple port |
| 756 | GitHub Actions Usage & Budget Management for Software and Dark Factories | MyFactory2026 | SKIP | GitHub Actions budgeting; design decision |
| 754 | Dark Factory loses replacement PR association after automatic revert | ta1kun | TAKE | Factory PR association bug; low risk fix |
| 720 | Design: an issue-tracker seam (so a project's issues can live outside GitHub) | croakingtoad | SKIP | Design discussion; not a simple port |
| 697 | BitBucket Support | Jas-Code | SKIP | Fork-only forge support; design decision pending |
| 687 | Allow the addition of routers for providers/models, such as FreeLLMAPI | duchewski | SKIP | Router design; not a simple port |
| 685 | Windows Orchestrator stays on Working after Codex returns its final answer | Jonjonagent | SKIP | Windows orchestrator hang; complex debugging |
| 682 | Feature: Gitea (and Forgejo) support for issues, PRs, checks and the factories | CumulusService | SKIP | Design decision pending (see DESIGN.md) |
| 609 | New feature: Add GitLab support via GitLab CLI (glab) | miesgre | SKIP | Design decision pending (see DESIGN.md) |
| 603 | Global cap on concurrently active sessions, with a queue | CumulusService | SKIP | Session cap design; not a simple port |
| 599 | macOS desktop becomes unresponsive while an attached runner sustains one CPU core | CumulusService | SKIP | macOS unresponsive issue; complex debugging needed |
| 567 | Support Claude in Chrome (mcp__claude-in-chrome__*) in CodeDen sessions | app/cumulus-agents | SKIP | Chrome Claude support; not a simple port |
| 564 | Proposal: UI translation (i18n) with Brazilian Portuguese (pt-BR) as the first extra language | wgvasque | SKIP | i18n design decision; needs maintainer agreement |
| 562 | Support Pi.dev | creativetags | SKIP | Pi.dev provider; design decision pending |

---

## Progress (this round)

Ported into the fork on `port/upstream-small-prs` (cherry-picked from upstream, authors credited; biome, full `pnpm typecheck` and targeted vitest suites pass), then merged to fork `main`:

- #795 test: give each test run its own temp folder and remove it on exit (leonvanzyl)
- #808 fix(server): read git's messages in English on every computer (ta1kun)
- #775 feat(server): tell every agent to edit with its file tool and literal paths (ta1kun)
- #779 feat(web): stop the running turn with Esc (ta1kun)
- #804 fix(web): keep the chat visible above a phone's keyboard (ta1kun)

Queued for a careful manual port (cherry-pick conflicts with fork-diverged code; recorded per row above): #787, #770, #784, #764, #797.

Upstream contributions from this fork: issue #813 (a Pi.dev proposal — to be closed as a duplicate of #562, which already tracks Pi support). The next planned contribution is the first small PR: the basic Pi provider adapter only, branched from `upstream/main` with tests; later pieces only if the maintainer shows interest.

## Notes

- **TAKE** items should be ported to the fork on a new branch, crediting the original author. Run `pnpm biome check`, `pnpm typecheck`, and `pnpm test` to verify, then merge.
- **SKIP** items are either fork-specific design decisions (Gitea, GitLab, BitBucket), complex debugging issues (CPU/RAM hangs, orchestrator hangs), or design proposals that require maintainer discussion. Note: Pi.dev MAY now go upstream (see issue #813); free-model and paid-model rules still stay in the fork.
- **ALREADY HAS** item #772 (Gemini CLI adapter over ACP) is already implemented in the fork - no action needed.
- Fork-only PRs to keep out: free-model/paid-model rules, freecode, DeepAI, Freepi, Freebuff, Capy (as noted by the project owner). Pi.dev MAY now go upstream (see issue #813 for proposal and split plan). Note: Check PRs #545 and #553 for Pi parts to strip if keeping in fork.
- Official PR #812 was closed; keep the change in the fork only, do not reopen or resubmit to the official repo.
- Three PRs (#545, #553) conflict and should be re-done on `upstream/main` with tests, only if the bug exists there and no official PR already covers it.
