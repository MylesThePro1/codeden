# Gitea and Forgejo

Status: first slice, read-only. A project whose `origin` is on a Gitea or Forgejo server syncs
its issues, pull requests, reviews and commit statuses into the same projections and events as
GitHub. Writing back to the forge and the factory stay GitHub-only for now.

The seam shape follows the Gitea work in [ta1kun/codeden](https://github.com/ta1kun/codeden)
(MIT, the same license as this repository), reimplemented here for a read-only slice: a forge
field on the existing `GitHubRepo` coordinates and one `Forge` interface under the GitHub
services, not a second project kind.

## What works

- **Detection.** An `origin` on a known server is suggested as Gitea in `ProjectDetection.gitea`
  (never applied over a GitHub match). Servers are: the public instances (`gitea.com`,
  `codeberg.org`), hosts listed in settings (`gitea.hosts`), and the user's `tea` logins
  (`tea login list -o json`). https, ssh and scp-style remotes match, with ports and sub-path
  installs. Adding the project connects it as a `github` project with `forge: "gitea"` and
  `serverUrl`; `POST /api/projects` may force it with `forge: "gitea"`.
- **Auth.** The token comes from the `tea` login for that server (`tea login helper get`),
  else the OS keychain's `gitea.token` (Settings > Secrets). It is kept in memory, sent only to
  its own server, and never logged or persisted.
- **Read sync.** The existing `GithubSync` polls Gitea projects through the forge seam:
  issues, pull requests (drafts, mergeability, reviews, requested reviewers, commits) and
  commit statuses as checks. It emits the same `github.synced` / `issue.*` / `pr.*` /
  `review.submitted` events, so `github_issues`, `github_prs`, the inbox reads and the work
  queue work unchanged.
- **Read endpoints.** `/api/projects/:id/github/issues`, `/prs`, the sync status and the
  all-projects work queue show a Gitea project's rows; the project page lists them.

## Not in this slice

- **Writes**: create issue/PR, comment, label, merge, evidence attachments, merge-fix. Live
  PR details and diffs (`/api/prs/:id`) are GitHub-only; they refuse a Gitea project with
  `409 forge_read_only`.
- **Factory and triage**: the factory is blocked for Gitea projects
  (`factoryEligibility`), and triage refuses them. Explicit non-goal until the read path has
  proven stable.
- **Docker sandboxes, runner pools, Box recovery and remote previews**: GitHub-only; Gitea
  projects are refused, not sent to github.com. (Docker sandboxes for Gitea are a separate
  follow-up.)
- **Finer-grained check data**: Gitea reports commit statuses (which Gitea Actions writes);
  check runs with start/completion times do not exist there.
- **Merge-state detail** (`behind`, `blocked`, required reviews), review-request teams,
  GraphQL batching, conditional reads (ETags) and rate-limit buckets. Gitea's API differs here;
  the projection fills what the shapes hold and leaves the rest unknown.
- **The web forge/server picker**, the `tea` setup checklist entry and `codeden doctor` check,
  and `gt` (gitea-cli) as the primary CLI. Only `tea` is read here.

## Coupling map

Where GitHub is wired in, at this commit. `forge` marks the places the Gitea slice touches.

### Detection and project identity

| What | Where |
|---|---|
| Forge enum, `forgeOf`, `onGithub`, `GitHubRepo.forge/serverUrl` | `packages/contracts/src/entities/project.ts:116-167` |
| `ProjectDetection.gitea`, `CreateProjectRequest.forge` | `packages/contracts/src/api.ts:79,95` |
| Remote parsing and the Gitea matcher hook | `apps/server/src/services/projects/detect.ts:33,181` |
| Create/refresh/reconcile the project | `apps/server/src/services/projects/project-service.ts:106,338`; `reconcile.ts:31,60` |
| Stored project row (`kind`, `github` JSON) | `apps/server/src/db/schema-core.ts:60-103`; `apps/server/src/db/rows.ts:34-78` |
| Self-hosted host setting | `packages/contracts/src/settings.ts:151` |

### Sync client and auth

| What | Where |
|---|---|
| GitHub client and auth | `apps/server/src/services/github/client.ts:77`; `auth.ts:24` |
| Forge seam and resolution | `apps/server/src/services/github/forge.ts:25,83` |
| GitHub implementation | `apps/server/src/services/github/forge-github.ts:12` |
| Gitea client, auth, forge, per-server registry, mapping | `apps/server/src/services/gitea/client.ts:31`; `auth.ts:43`; `forge.ts:34`; `forges.ts:23`; `mapping.ts` |
| Sync loop and comment fills | `apps/server/src/services/github/sync.ts:91`; `issues.ts:85` |
| Wiring | `apps/server/src/services/container.ts` (`GiteaForges`, `ProjectService`, `GithubService`) |

### Projections and events

| What | Where |
|---|---|
| Projection tables (`github_issues`, `github_prs`, `github_sync_state`) | `apps/server/src/db/schema-github.ts:13,37,76` |
| Event payloads | `packages/contracts/src/github.ts:316-357` |
| Applying events, reset on repo change | `apps/server/src/events/projector.ts:136`; `apps/server/src/services/github/projection.ts:19,48,77` |

### Factory environment

| What | Where |
|---|---|
| Factory GitHub port | `apps/server/src/services/factory/github-port.ts:123,242` |
| Factory context and branch | `apps/server/src/services/factory/context.ts:93` |
| Eligibility (Gitea blocked here) | `apps/server/src/services/github/github-service.ts:947` |
| Merge/CI reads | `apps/server/src/services/factory/checks.ts`; `ci-policy.ts`; `github-port-prs.ts`; `merge.ts` |
| Factory test environment | `apps/server/test/support/factory-env.ts` |

## Seam questions for the PM and the other forge agents

1. **One shape.** This slice keeps `kind: "github"` for every forge and adds `forge`/`serverUrl`
   to `GitHubRepo` (the reference shape). Should GitLab/BitBucket do the same, or does the
   shared seam generalize `kind` to a forge enum? One answer, not four.
2. **Token source.** `GithubTokenSource` now has `tea`; each forge CLI would add its own value.
   A single `cli` value plus a forge field would scale better.
3. **Capability flags.** The reference has `Forge.evidence`; this slice's reduced interface has
   no capabilities yet. Forges differ on evidence branches, attachments, merge APIs and
   check runs, so the shared interface should carry them explicitly.
4. **Trust.** Gitea author association comes from collaborator permission. GitLab and
   BitBucket have their own access models; the seam should say what "trusted" means per forge
   rather than assume GitHub's `author_association`.
5. **Factory gates.** Factory merge checks read many GitHub-only details. The factory stays a
   non-goal here; whoever enables it should route every read through the seam and name the
   missing ones, not fall back to GitHub.

## Phase 2

Write paths (issue/PR/comment/label/merge), the web forge picker, `tea`/`gt` setup and doctor
checks, factory and triage on Gitea, Docker sandboxes, evidence attachments, and the full
reference seam (trust, CI policy, revert, vision PR).
