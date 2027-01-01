# Fork intake record

This page records what was reviewed from other CodeDen forks and the upstream repository on
2027-01-01, what was taken into `MylesThePro1/codeden`, and what was rejected and why.

All reviewed forks are forks of `leonvanzyl/codeden` under the MIT License in `LICENSE`
(Copyright © 2026 Leon van Zyl). Their code was treated as untrusted during review: diffs were
read before anything was ported, no fork install scripts were run, and no new network endpoints,
telemetry, credential handling or weakened local API authentication were accepted. Attribution
is kept in commit messages, `NOTICE`, and the file headers of ported code.

## Upstream sync

- Merged `leonvanzyl/codeden` at 0.18.0 (`e4f27fa8d`, `cde839fd3`) into the fork.
- Resolved conflicts in favour of both sides where they were independent: kept this fork's extra
  routes (income goal, project groups, send-once) and removed the obsolete `about`/`newProject`
  orchestration fields that 0.18 replaced with the per-project Den rooms. Took upstream's newer
  realtime socket liveness and activity watcher, and adapted the fork's queue-hold API to it.
- No fork feature was removed: free providers, Freebuff model pinning, usage reporting, the
  Unrestricted default for agent-started sessions, and settings defaults remain in place.

## Taken

| Source | Feature | Fork PR |
| --- | --- | --- |
| `harperaa/codeharden` #209 (`7e5a26882`) | Harden usage report CSV export against formula injection | #718 |
| `kingpeti/VisualDen` #322 (`fab8e5c3b`) | Search guided-setup keys byte-by-byte (`LC_ALL=C`) so non-UTF-8 bytes cannot hide keys | #719 |
| `harperaa/codeharden` #251 (`304121a27`) | Linear-time trailing-slash patterns and Markdown link-text escaping | #720 |
| `harperaa/codeharden` #256 (`67c5afd24`) | Linear-time covered-click failure matching | #721 |
| `harperaa/codeharden` `51db0ffee` | Map invalid git push remote errors to HTTP 400 | #722 |
| `harperaa/codeharden` #222 (`9c4f11653`) | Do not clear the desktop badge before the snapshot loads | #723 |
| `croakingtoad/codeden` CDEN-266 (`355e13887`) | Clamp GitHub `retry-after` waits to 1 s..15 min | #724 |
| `croakingtoad/codeden` CDEN-285 (`012da4d71`) | Stable final tie-break in factory queue order | #725 |
| `kingpeti/VisualDen` #330 (`861ebe1dc`) | Never treat locked/damaged settings or runner ledger files as empty | #726 |
| `ta1kun/codeden` / upstream #783 (`22447d8ea`) | Opt-in clean agent sessions per project | #727 |
| `ryanthabot/codeden` #169 (`dc830a6ff`) | Cap `share_to_chat` `imageBase64` before decoding | #728 |
| `ryanthabot/codeden` #273 (`2ecbdb311`) | Judge programs named by `git push --exec` / `--receive-pack` | #729 |

Each port kept its original tests (adapted to this fork where the surrounding types differ) and
adds no network endpoint, telemetry, credential flow or local API authentication change. The
locked-files port reuses `retryTransientFs`, which this fork originally contributed upstream.

## Deferred (tracked as issues)

These were judged useful but are larger or need a deliberate owner decision, so they were not
ported in this round:

- **codeharden**: Find in session (Ctrl/Cmd+F over the full conversation), session details
  subagents overview, copy a skill to another scope, projects without GitHub local-work fixes,
  CI-finish session wake, and the Tier 3 provider-approval hardening (partly conflicts with this
  fork's Unrestricted default).
- **VisualDen**: database backups / safe start / restore; the shared hook-point framework was
  rejected because it exists to reduce VisualDen's own merge conflicts and does not fit this
  fork's layout.
- **croakingtoad**: its whole `itsaplan` tracker stack is incompatible with our 0.18 tracker
  seam. Small dev-tooling fixes (live test filters, checks-env deadline) are not urgent.
- **ryanthabot**: factory/GitHub text redaction batch; remaining risk-classifier gaps (bare
  refspecs, `gh release run download` targets, `ext::` via config, `GIT_SSH`); open-PR fixes for
  archived-session limit waits and provider-switch shutdown cleanup. These predate 0.18 and
  need re-targeting.
- **c0d3x27**: OpenCode MCP-ready wait and text-tool-call retry; unattended approval hold;
  default-branch picker and refusal of missing explicit base refs; nullable daily merge limit;
  initialize empty folder as local Git repository; strict utility-model fallback switch.
- **ta1kun**: link PRs agents open themselves (upstream #799); phone notifications via ntfy /
  Gotify (upstream #782); Unrestricted guard gaps (upstream #787); inline-script false
  positives (upstream #764); phone menu project height (upstream #797).

## Rejected

- **Rebranding and identity changes** (`kingpeti/VisualDen` #326 and the CodeHarden app/home/
  port/app-id changes): would rename our fork, move its data folder and disable our updater.
- **Release and install automation** (codeharden self-update channels, `release.sh`,
  `publish.sh`, fork sync workflows, setup scripts): shell installers, publishing credentials and
  release plumbing that this fork does not use; no install script was run.
- **Cloud sandboxes / Vercel endpoints** (codeharden): new outbound endpoints, provider API keys
  stored at a third-party proxy and a compute/spending ledger that clashes with this fork's
  no-spend stance.
- **Secure Foundation templates and the CodeHarden dashboard/verification/handoff tree**: tied to
  `apps/server/src/harden/**` which this fork does not have, and several add mandatory approval
  prompts that conflict with this fork's Unrestricted default.
- **Dependency bumps** (codeharden): ws, js-yaml, parse5, cross-spawn and semver are already at
  the versions they propose.
- **c0d3x27 native local forge / Software Factory / Dark Factory** (#12-#14): a ~10.7k-line
  parallel local-forge architecture that overlaps this fork's own `services/local-work` stack.
  Its earlier features (voice, attachments, create/delete folder) are already in this fork.
- **c0d3x27 factory defaults / onboarding**: depends on their local forge and rewrites the factory
  service; only the smaller optional parts were deferred.
- **ta1kun per-project "Agents may run Unrestricted"** (#766): this fork deliberately does not
  adopt agent-triggered never-ask levels; our permission clamp stays.
- **ta1kun project opens on PM** (#794): our project page has no PM tab layout.
- **ta1kun Gitea feature set / Den stop-question fixes**: our Gitea slice and 0.18 Den rooms are
  different implementations.
- **croakingtoad itsaplan tracker integration**: ~200 tracker-specific commits and a separate
  database/credential path that would replace our 0.18 tracker seam and GitHub/Azure adapters.
- **ryanthabot release plumbing and product features not in scope**; its first security batch
  (PGP-armor, numeric-secret/underscore redaction, password URLs, evidence redaction) was already
  absorbed in earlier syncs (#380, #401).
- **Fork-specific tests, docs, CI, footprint ledgers** and any change that only made sense for
  another fork's branding.
