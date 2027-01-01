# Upstream Review: leonvanzyl/codeden open PRs and Issues

This document records the review decision for every open pull request and open issue in the official repository `leonvanzyl/codeden`. The fork is `MylesThePro1/codeden`.

Snapshot: 2026-12-31 (27 open pull requests, 34 open issues). Upstream was read only; nothing was commented on, reviewed or opened there.

## Decisions Legend
- **TAKE**: Port the change to the fork on a new branch (credit the author). Run biome, typechecks and tests, then merge.
- **PORTED**: The change is already in the fork (an earlier round or this refresh).
- **ALREADY HAS**: The fork independently has the same behaviour (or its own equivalent).
- **QUEUED**: Needs a careful manual port because the fork diverged.
- **WATCH**: Review again when there is activity or when the fork adopts the area.
- **SKIP**: Do not port; not beneficial, risky, or a fork-specific design decision.

---

## Open Pull Requests (27 total)

| PR # | Title | Author | Decision | Reason |
|------|-------|--------|----------|--------|
| 815 | fix(web): carry rounded seconds into minutes in durations | monlex13 | PORTED | Fixed in `apps/web/src/lib/format.ts`; no `1m 60s` anymore |
| 808 | fix(server): read git's messages in English on every computer | ta1kun | PORTED | Ported earlier; `LC_MESSAGES=C` in `apps/server/src/services/exec.ts` |
| 804 | fix(web): keep the chat visible above a phone's keyboard | ta1kun | PORTED | Ported earlier; viewport meta in `apps/web/index.html` |
| 799 | fix(server): link the pull requests agents open themselves | ta1kun | TAKE | Links PRs agents open with `gh pr create`; clear benefit, low risk |
| 797 | fix(web): give the projects the height of the phone menu | ta1kun | QUEUED | Touch layout only; fork sidebar differs |
| 795 | test: give each test run its own temp folder and remove it on exit | leonvanzyl | PORTED | Ported earlier; `scripts/test-temp-dir.ts` |
| 794 | feat(web): open a project on its project manager | ta1kun | SKIP | Fork project page has no Project-manager tab |
| 787 | feat(providers): refuse a run-time path once at Unrestricted before asking | ta1kun | QUEUED | Security-sensitive classifier divergence |
| 785 | feat(factory): add factory defaults, project onboarding and a configurable daily merge limit | c0d3x27 | TAKE | Factory defaults and merge limit; larger feature |
| 784 | fix(opencode): use registered MCP tool names and recover literal calls | c0d3x27 | QUEUED | Fork's OpenCode stack diverged |
| 783 | feat: add a project switch for clean agent sessions | ta1kun | TAKE | Clean agent sessions; good UX improvement |
| 782 | feat: phone notifications through ntfy or Gotify | ta1kun | TAKE | Owner call: adds an outbound notification surface |
| 779 | feat(web): stop the running turn with Esc | ta1kun | PORTED | Ported earlier |
| 778 | feat(web): show how full the context is in every chat's header | ta1kun | ALREADY HAS | Context chip came with #227 |
| 775 | feat(server): tell every agent to edit with its file tool and literal paths | ta1kun | ALREADY HAS | Fork has the same rule (`FILE_TOOL_EDITS_RULE`) |
| 770 | fix(opencode): run utility one-shots in a temporary session | c0d3x27 | QUEUED | Fork's shared-server one-shot design differs |
| 769 | feat(factory): add native Dark Factory discovery and autonomous local improvement | c0d3x27 | WATCH | Overlaps the fork's local-work factory (not a sync candidate) |
| 768 | feat(factory): run the Software Factory natively on local Git repositories | c0d3x27 | WATCH | Overlaps the fork's local-work factory |
| 767 | feat(projects): add a native local Git and issue-tracking foundation | c0d3x27 | WATCH | Overlaps the fork's local-work services |
| 766 | feat(server): per-project switch to let agents run Unrestricted | ta1kun | SKIP | Fork policy: never-ask permission levels are not adopted (#210) |
| 764 | fix(providers): stop inline-script false positives on CodeDen's home | ta1kun | QUEUED | Classifier-sensitive; fork already reworked this area |
| 755 | feat: add pluggable repo providers and full Gitea support | unimonkey1994 | SKIP | Fork already has its own Gitea/forge seam |
| 731 | feat(voice): on-demand read aloud and native local Kokoro TTS | c0d3x27 | SKIP | Owner decision; voice is outside the fork's core |
| 727 | feat(projects): let users permanently delete a local project folder from the sidebar | c0d3x27 | SKIP | Deletes real files; wait for an explicit owner call |
| 699 | refactor(server): move GitHub Issues behind a tracker-neutral IssueTracker seam | croakingtoad | ALREADY HAS | Fork landed the seam in #180/#346 and Azure adapter in #265 |
| 667 | feat(web): selectable and customizable themes | ShayGus | SKIP | Leave themes to the maintainer |
| 596 | feat: project groups with shared skills and shared memory | mvdpoel | SKIP | Leave project groups to the maintainer |

---

## Open Issues (34 total)

| Issue # | Title | Author | Decision | Reason |
|---------|-------|--------|----------|--------|
| 807 | Local merges give a generic error when git doesn't speak English | ta1kun | PORTED | Covered by upstream PR #808, already in the fork |
| 803 | Phone keyboard pushes the chat off the screen and leaves an empty gap (Chrome on Android) | ta1kun | PORTED | Covered by upstream PR #804, already in the fork |
| 798 | Pull requests agents open with `gh pr create` never reach the inbox | ta1kun | TAKE | Pairs with PR #799 |
| 796 | The project list is squeezed in the phone menu | ta1kun | QUEUED | Pairs with PR #797; touch layout only |
| 793 | Open a project on its project manager, with Sessions as the second tab | ta1kun | SKIP | Fork does not have that project layout |
| 786 | Unrestricted: refuse a path only known at run time once, instead of waiting for the user | ta1kun | SKIP | Fork policy (#210/#206) |
| 781 | Project switch to start agent sessions without personal hooks and plugins | ta1kun | TAKE | Pairs with PR #783 |
| 780 | Phone notifications when an agent needs you (ntfy) | ta1kun | TAKE | Pairs with PR #782; owner call |
| 777 | Esc should stop the running turn | ta1kun | PORTED | Covered by upstream PR #779, already in the fork |
| 776 | Show how full the context is in every chat's header | ta1kun | ALREADY HAS | Context chip (#227) |
| 774 | Agents stop for approval on inline edit scripts and variable-path writes | ta1kun | ALREADY HAS | Fork has `FILE_TOOL_EDITS_RULE` |
| 773 | PM sessions can't clean up their own worktrees — disk fills up over time | ogungbadeshalom | WATCH | Worktree cleanup is tracked in #226/#128 family |
| 772 | feat(providers): Gemini CLI adapter over ACP | MylesThePro1 | ALREADY HAS | Already implemented in the fork |
| 771 | Let a project run teardown commands and declare disposable ignored files, so worktrees with a generated .env are released on archive | dan-northpeak | WATCH | Mapped to #226; owner hold |
| 765 | Per-project switch to let agent-started sessions run Unrestricted (off by default) | ta1kun | SKIP | Fork policy (#210/#206) |
| 763 | Risk classifier: inline scripts with JSDoc `/**` or `../` imports ask at every level | ta1kun | WATCH | Classifier is protected; fork already has related guards |
| 759 | Process hangs with high CPU/RAM usage with `npx codeden` in WSL | dan-northpeak | WATCH | WSL-only; not this Windows setup |
| 756 | GitHub Actions Usage & Budget Management for Software and Dark Factories | MyFactory2026 | SKIP | Touches factory budgets and GitHub Actions |
| 754 | Dark Factory loses replacement PR association after automatic revert | MyFactory2026 | WATCH | Reproduce in the fork's revert/rebuild path before adopting |
| 720 | Design: an issue-tracker seam (so a project's issues can live outside GitHub) | croakingtoad | ALREADY HAS | Fork landed its own seam (#180/#346) |
| 697 | BitBucket Support | Jas-Code | SKIP | Fork-specific forge scope; see DESIGN.md |
| 687 | Allow the addition of routers for providers/models, such as FreeLLMAPI | duchewski | SKIP | Router design; not a simple port |
| 685 | Windows Orchestrator stays on Working after Codex returns its final answer | Jonjonagent | WATCH | Needs reproduction with OpenCode/Codex on Windows |
| 682 | Feature: Gitea (and Forgejo) support for issues, PRs, checks and the factories | ta1kun | SKIP | Fork already has a Gitea slice; design decision |
| 649 | Let the Software Factory split mixed features and choose builders by issue label | bradvin | ALREADY HAS | Fork has label-based builder selection (#157) |
| 647 | Feature request: Open remote CodeDen servers in the desktop app | bradvin | SKIP | Remote access design decision |
| 609 | New feature: Add GitLab support via GitLab CLI (glab) | miesgre | SKIP | Other code hosts are out of scope |
| 603 | Global cap on concurrently active sessions, with a queue | CumulusService | ALREADY HAS | Done in #3 (PR #47) |
| 599 | macOS desktop becomes unresponsive while an attached runner sustains one CPU core | CumulusService | SKIP | Complex macOS debugging; no simple port |
| 573 | Feature: Giga-Factory | harperaa | SKIP | Owner decision |
| 567 | Support Claude in Chrome (mcp__claude-in-chrome__*) in CodeDen sessions | app/cumulus-agents | SKIP | Not needed |
| 564 | Proposal: UI translation (i18n) with Brazilian Portuguese (pt-BR) as the first extra language | wgvasque | SKIP | i18n design decision |
| 562 | Support Pi.dev | creativetags | ALREADY HAS | Fork already supports Pi (#465) |
| 554 | Feature Request: Gemini image generation by login, not API | phonefixdfw | SKIP | Provider-specific feature; owner decision |

---

## Progress

- 2026-12-31: refreshed the open-item snapshot (27 PRs, 34 issues); fixed upstream PR #815's duration rounding in the fork; no upstream interaction.
- Earlier rounds ported #795, #808, #779 and #804 (authors credited) and recorded the larger upstream candidates above.

## Notes

- **TAKE** items should be ported to the fork on a new branch, crediting the original author. Run `pnpm typecheck`, `pnpm lint`, and `pnpm test` to verify, then merge.
- Never comment, review or open anything upstream without the owner's explicit yes.
- Fork-only work stays out of upstream.
