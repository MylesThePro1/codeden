# GitLab (through `glab`)

The first slice of GitLab support, mirroring [upstream #609](https://github.com/leonvanzyl/codeden/issues/609) and tracked in this fork as #187. It is read-only: CodeDen detects a GitLab remote, checks the user's own `glab` login, and reads issues, merge requests and head pipeline checks on demand.

A GitLab project is still `kind: "local"` in this slice. A forge-neutral project kind is a shared seam with the BitBucket (#697) and Gitea/Forgejo (#682) work, so it is coordinated separately rather than redefined here.

## Authentication

`glab` owns GitLab authentication. CodeDen stores no GitLab token, reads none, and passes none:

- It asks `glab auth status --all --output json` (older glab: the text output). That report says which hosts have a login; it never contains the token.
- Every API call is a `glab api --hostname <host> <path>` process. glab signs it with the credentials in its config or keyring.
- CodeDen never runs `glab auth token`, never passes `--show-token`, and never reads glab's config file or keyring itself.

The first-run setup checklist has a **GitLab CLI** check (`glab --version`, `glab auth status`); signing in runs `glab auth login` in the setup terminal. A self-hosted instance is signed in with `glab auth login --hostname <host>`.

## Detection

Adding or re-detecting a project reads `origin` and fills `ProjectDetection.gitlab` (`GitLabRepo`: host, full namespace path, remote URL, default branch). GitHub detection is unchanged; the fields are additive.

A host counts as GitLab when:

- it is `gitlab.com`, or
- its name contains `gitlab` (`gitlab.example.com`), or
- it is configured: `CODEDEN_GITLAB_HOSTS` (comma-separated) or a host `glab` is signed in to. This is how an instance with an unrelated name (`git.example.com`) is recognised.

Both https and ssh remotes work, including scp-style (`git@host:group/repo.git`), ports (`ssh://git@host:2222/group/repo.git`) and nested subgroups (`group/sub/repo`). Credentials embedded in a URL are ignored and never stored. The host is kept without its port, because `glab --hostname` takes a hostname only; glab's own configuration carries the API host and port.

## Reading

| Endpoint | What it does |
|---|---|
| `GET /api/gitlab/connection` | Whether `glab` is signed in, and to which hosts |
| `GET /api/projects/:id/gitlab` | The detected repository and the last read (empty before one) |
| `POST /api/projects/:id/gitlab/sync` | Reads GitLab now and returns the result |

One sync makes three `glab api` calls: the project (`projects/<url-encoded path>`), 100 open issues and 100 open merge requests. Results are kept in memory, not in the event log, in this slice.

Where a GitHub shape fits, it is reused:

| GitLab | CodeDen shape |
|---|---|
| Issue | `GithubIssue` unchanged: `iid` → `number`, `web_url` → `url`, `user_notes_count` → `comments`, `labels`, `author.username`, description, timestamps |
| Merge request | `GitLabMergeRequest`: `iid`, title, GitLab state plus a `prState` (`draft`/`open`/`closed`/`merged`), branches, head SHA, author, timestamps |
| `detailed_merge_status` / `merge_status`, `has_conflicts` | `mergeStatus` and `Mergeable` (`mergeable`, `conflicting`, else `unknown`) |
| Head pipeline | `GithubChecksSummary` / `GithubCheck`: one check, `pipeline #<id>`, with the pipeline's status mapped to a check status and conclusion |

## Capability gaps

These are named in every response (`capabilityGaps`) so no surface claims GitHub parity:

- **Reviews and approvals.** GitLab's approval rules and the `/approvals` endpoint do not match GitHub's review states; `reviewDecision` is not mapped.
- **Requested reviewers, linked issues, commits, session link.** Not mapped in this slice.
- **Per-job checks.** One check per head pipeline; job detail needs another call per pipeline.
- **Pagination.** The first 100 open issues and merge requests only.
- **Write paths.** Creating or merging MRs, comments and labels are Phase 2.
- **Factories, trusted authors, evidence, PR feedback.** GitHub-only in this slice.

## Phase 2

- Write paths once they fit cleanly: create an MR from a session branch, comment, labels, merge with GitLab's merge checks.
- Approvals and reviews in the PR shape, and per-job checks.
- Pagination and incremental reads.
- A forge-neutral project kind and a GitLab panel in the workbench, agreed with the BitBucket and Gitea work.
- Factory intake, trusted authors from GitLab membership, evidence on MRs, and persisted projections in the event log.

## Tests

`apps/server/test/gitlab-sync.test.ts` runs a fake `glab` executable (`apps/server/test/support/fake-glab.mjs`) that answers the JSON the client parses, against a real temporary git repository with a GitLab origin. It covers issue/MR/pipeline mapping, the conflict and failed-pipeline mapping, a missing login (`gitlab_not_connected`), a missing glab (`glab_not_installed`) and a non-GitLab origin (`not_gitlab`). No live GitLab account is needed; `glab` is not installed on this machine, so there was no live smoke.
