# The issue-tracker seam

Status: design + Phase 1 (the port and the GitHub adapter). Fork issue: [#180], mirroring
upstream [leonvanzyl/codeden#720]. Upstream [#699] is the full-seam reference implementation;
this fork evaluated it in [#217]. Nothing here is posted upstream: the fork keeps its own
issues and PRs.

Since Phase 1 landed, the Azure DevOps work-item adapter ([#265],
`apps/server/src/services/tracker/azure-issue-tracker.ts`) runs the same shared contract
suite as the GitHub adapter, with the registry resolving it from a project's Azure `origin`.
The projection half of Phase 2 (`tracker_issues`, a project tracker setting) is still ahead.

## 1. Why

CodeDen assumes a project's issues live in GitHub Issues, on the same repository as its pull
requests. The factory takes issues in, triages them, labels them, comments on them, closes
them, links PRs to them, lists them in the work queue and reports them in the digest. All of
that code is written against GitHub's API and GitHub's projection tables.

That welds the issue tracker to the code host. A team that plans work in another tracker
(itsaplan, Linear, Jira, GitLab Issues, ...) cannot drive CodeDen from its own backlog. The
goal is to make the issue tracker a per-project choice behind one port, while pull requests,
checks, reviews, evidence and merges stay with the code host (GitHub today).

This document maps today's coupling, proposes the port, and phases the migration. Phase 1
(the port, the registry, the GitHub adapter and the factory's issue call sites behind it) is
implemented in this PR. No second tracker backend is built here.

## 2. Where GitHub is welded in today

Three layers are involved, and they need different treatment:

1. **Remote operations** (read/write an issue, a comment, a label, a status): these belong to
   the tracker port.
2. **Local projections** (`github_issues`, `github_prs`, sync cursors): these belong to the
   tracker's sync, and move in Phase 2 with the `tracker_issues` migration.
3. **Policy and UI that branch on `project.kind === "github"`**: these should read capability
   flags. A repository-wide guard (`check:tracker-kind`) is a Phase 2 step.

Line numbers are from this branch (Phase 1 applied), so `github-port.ts` already reflects the
migration below.

### 2.1 Sync and the issue projection

| Call site | file:line | Today | Under the seam |
|---|---|---|---|
| `GithubSync` polls issues and PRs together | `apps/server/src/services/github/sync.ts:89` | One loop, GitHub-only | Stays GitHub-specific for GitHub projects. A shared `TrackerSync` takes the issue half in Phase 2. |
| First import (baseline) | `sync.ts:258` | Lists open + recently closed issues and PRs, appends one silent `github.synced` | Tracker `sync`/import; PR half stays GitHub |
| Incremental poll | `sync.ts:317` | `GET /issues` with ETag/since overlap; diffs into `issue.*` / `pr.*` | Tracker `sync(cursor)`; the PR refresh stays GitHub |
| Issue row mapping | `sync.ts:426` (`issueOf`) | REST issue → `GithubIssue` | Adapter maps to `TrackerIssue` |
| Comment fill | `apps/server/src/services/github/issues.ts:82` (`fillNewComments`) | Lists comments, strips CodeDen's marker, degrades to a count | Tracker `getComments` / `newComments` |
| Issue diff → events | `apps/server/src/services/github/diff.ts` (`diffIssue`) | GitHub fields → `issue.opened/labeled/updated/commented` | Shared `TrackerSync` in Phase 2 |
| Projection reads | `apps/server/src/services/github/store.ts:27` (`issues`), `:44` (`issue`) | SQLite over `github_issues` | `tracker_issues` in Phase 2 |
| Sync wiring | `apps/server/src/services/github/github-service.ts:160` | Constructs `GithubSync` | Registry + per-tracker sync loop in Phase 2 |

The `issue.*` event payloads are in `packages/contracts/src/github.ts:316`; they carry the
full projection row, so the event log is the source of truth the projections rebuild from.

### 2.2 Factory intake and triage

| Call site | file:line | Today | Under the seam |
|---|---|---|---|
| Intake from open issues | `apps/server/src/services/factory/intake.ts:79` (`intakeIssues`), reads at `:86` | `ctx.github.openIssues` (projection) → factory items | Same item flow; the issue read moves to the tracker's projection in Phase 2 |
| Trusted viewer | `intake.ts:93` | `ctx.github.viewerLogin()` | Tracker `viewerLogin()` (Phase 2; global today) |
| Closed-issue reconciliation | `intake.ts:131-152` | Reads `ctx.github.issue(...)` | Tracker issue read |
| Classify queue | `intake.ts:160` (`classifyPending`), labels at `:180` | Issue labels steer type | Tracker issue labels |
| Classify + announce | `intake.ts:187`, `:210` (`announceType`), label/comment at `:218`, `:230` | `labelIssue`, `comment` | **Migrated in Phase 1** (`IssueTracker.setLabels`, `comment`) |
| File an issue for an item | `intake.ts:244` (`createIssueFor`), `:251` | `createIssue` | **Migrated in Phase 1** (`IssueTracker.createIssue`) |
| Failed-check intake | `intake.ts:272`, creates at `:286` | Opens a bug issue | **Migrated in Phase 1** |
| Factory issue port | `apps/server/src/services/factory/github-port.ts:123` (`FactoryGithub`), issue methods `:126-155` | One GitHub-shaped port | Phase 1: issue operations delegate to `IssueTracker` (`:288-336`). Phase 2 splits `FactoryIssues` from `FactoryCodeHost`. |
| Label trust | `apps/server/src/services/factory/label-trust.ts:31`, `trust.ts:54` (`trustedLabels`) | `isGithubProject`, label applications | Tracker `labelApplications` (GitHub-only for now) |
| Comment trust | `apps/server/src/services/factory/comment-trust.ts:45`, `:48`, `:51` | `isGithubProject`, `viewerLogin`, `commenters` | **Commenters migrated in Phase 1** |
| Hold / release / split / lessons | `apps/server/src/services/factory/hold.ts:195`, `:112`, `:161`; `split.ts`; `lessons.ts` | Label and comment through `ctx.github` | **Migrated in Phase 1** through the same port methods |
| Triage write | `apps/server/src/services/github/issues.ts:274` (`triageIssue`), service at `github-service.ts:313` | Labels, comments, closes, returns the projection | Phase 2: a composite of tracker `setLabels` + `comment` + `setStatus` |
| Triage readers | `apps/server/src/services/orchestration/github-port.ts:27`, `orchestration/ports.ts:28`, MCP `apps/server/src/mcp/tools/pm/github.ts:56`, routes `apps/server/src/routes/github.ts:46`, `:56`, `:65` | `GithubPort` / `GithubService` | Phase 2: `IssuesPort` |

Factory eligibility itself still requires a GitHub project
(`apps/server/src/services/github/github-service.ts:941`, `factory/controls.ts:24`); Phase 2
turns that into `requiresCodeHost` + `requiresTracker`.

### 2.3 Pull-request linkage

| Call site | file:line | Today | Under the seam |
|---|---|---|---|
| PR body closes the issue | `apps/server/src/services/github/pull-requests.ts:59` (`pullRequestBody`), `:65` | Hard-coded `Fixes #N` | Tracker `closingKeywordFor(n)` (Phase 2 wiring; the adapter has it now) |
| Closing keywords parsed | `apps/server/src/services/github/graphql.ts:237` (`closingIssueNumbers`) | `#N` regex | Tracker `parseClosingRefs(body)` |
| Linked issues on a PR | `graphql.ts:268-269` | Body keywords + GitHub's closing references | PR stays GitHub; the issue half can come from the tracker |
| Merged PR that closed an issue | `factory/github-port.ts:351` (`mergedPrClosing`) | Projection `linkedIssues` | GitHub PR side; tracker supplies the issue |
| Session ↔ PR lookup | `github-port.ts:358` (`prForSession`) | GitHub projection | Stays GitHub |
| Closed-issue outcome | `factory/closed-issues.ts:28-65` | Issue closed on GitHub stops the item, names the resolving PR | Tracker status event + GitHub PR read |
| Early/unlinked PR adoption | `factory/spec-early-pr.ts:39-50`, closing at `:100` | PR branches and `Fixes` | Stays GitHub for PRs; issue link via port |
| Follow-up notices | `apps/server/src/services/github/follow-up.ts:90` | `pr.linkedIssues` | Stays GitHub |
| Automation prompt | `apps/server/src/services/automations/triage-prompts.ts:65` | Tells the agent to write `Fixes #${issue.number}` | Tracker keyword |
| CodeDen's own comments | `apps/server/src/services/github/issues.ts:210-221` | Hidden marker distinguishes CodeDen from people | Adapter must keep an equivalent |

### 2.4 The work queue (#101)

| Call site | file:line | Today | Under the seam |
|---|---|---|---|
| Queue contracts | `packages/contracts/src/github.ts:474-700` (query `:510`, entry `:594`, response `:641`) | Issue + PR entries in one list | Issue entries come from the tracker's projection in Phase 2; PR entries stay |
| Queue service | `apps/server/src/services/github/github-service.ts:555` (`workQueue`) | Merges `github_issues` and `github_prs` pages | Same read model over `tracker_issues` in Phase 2 |
| Project facet | `github-service.ts:687` (`workQueueProject`), `:941` (`factoryEligibility`) | `kind === "github"`, sync freshness | Capability flags + tracker sync status |
| Row actions | `github-service.ts:732` (`sendWorkQueueItemToPm`), `:782` (`startWorkQueueFactoryItem`), `:818` (`workQueueEntryOrThrow`) | Reads GitHub projections, requires a GitHub project | Tracker entry reads |
| Store queries | `apps/server/src/services/github/store.ts:79` (`queueIssues`), `:110` (`queuePrs`), `:143` (`queueCounts`), `:168` (`sessionsForQueue`) | SQL over GitHub tables | `tracker_issues` for the issue half |
| Routes | `apps/server/src/routes/github.ts:93-105` | HTTP | Unchanged shape |

The work queue is a read model: it makes no GitHub calls. That is why it is not a Phase 1
target: it moves with the projection (Phase 2), not with the port.

### 2.5 Digest, inbox and notices

| Call site | file:line | Today | Under the seam |
|---|---|---|---|
| Factory digest | `apps/server/src/services/factory/digest.ts:37` (`writeDigest`), `:93` (`needsYouItems`), `:291` (`lessonSource`), `:297` (`renderDigest`) | Renders issue/PR numbers from factory items; no GitHub call | Unchanged: it reads item data, not the tracker |
| Orchestration digest | `apps/server/src/services/orchestration/digest.ts:286` | Renders `#N` and linked issues | Unchanged text; a tracker key would render as `PROJ-12` in Phase 2 |
| Triage inbox | `apps/server/src/services/github/triage-inbox.ts:57` | Resolves a triage note when its issue closes | Tracker close event |
| Review inbox | `apps/server/src/services/github/review-inbox.ts` | PR reviews | Stays GitHub |
| PM notices | `apps/server/src/services/orchestration/github-notices.ts:126` | PR notices with `linkedIssues` | Stays GitHub for PRs |
| Session GitHub view | `github-service.ts:499` (`sessionGithub`) | Issue ref + PR | `IssueRef` in Phase 2 |

The digest is therefore not a coupling point: it consumes factory items and inbox items, and
the issue identity in them (`GitHubIssueRef`) is what Phase 2 generalises.

### 2.6 Connection, identity and project settings

| Call site | file:line | Today | Under the seam |
|---|---|---|---|
| Project kind | `packages/contracts/src/entities/project.ts:127-128` | `github` \| `local` | `tracker` config (nullable) in Phase 2 |
| GitHub connection | `github-service.ts:262` (`connection`), contracts `github.ts:18` | Token from `gh`/keychain, viewer login | Tracker `viewerLogin`; connection settings per tracker in Phase 2 |
| Issue refs on sessions/items | `packages/contracts/src/common.ts:93` (`GitHubIssueRef`) | `{ number, url, title }` | `IssueRef` with `key` in Phase 2 |
| Automations need GitHub | `apps/server/src/services/automations/sources.ts:296`, `templates.ts:152` | `requiresGithub` | `requiresCodeHost` + `requiresTracker` in Phase 2 |
| MCP tools | `apps/server/src/mcp/tools/github/*.ts`, `mcp/tools/pm/github.ts` | GitHub-shaped requests | Same shapes over the port; rename in Phase 2 |

## 3. The proposed port

Contracts-first, in `packages/contracts/src/issue-tracker.ts` (Phase 1 already adds it).
Everything the factory, the PM and the inbox call goes through one `IssueTracker` per
project, resolved by a `TrackerRegistry`. Callers read capability flags; they never branch
on the tracker kind.

```ts
interface IssueTracker {
  readonly projectId: string;
  capabilities(): TrackerCapabilities;
  viewerLogin(): Promise<string | null>;
  issueAuthor(number: number): Promise<TrackerAuthor>;
  commenters(number: number, opts: { pr: boolean }): Promise<TrackerAuthor[]>;
  listIssues(opts?): Promise<TrackerIssue[]>;
  getIssue(number: number): Promise<TrackerIssueDetails>;
  createIssue(req): Promise<TrackerIssueRef>;
  comment(number: number, body: string): Promise<{ id: string; url: string }>;
  setLabels(number: number, change: { add: string[]; remove: string[] }): Promise<void>;
  setStatus(number: number, status: "started" | "completed" | "canceled"): Promise<void>;
  issueUrl(ref): string;
  closingKeywordFor(number: number): string;
  parseClosingRefs(body: string): number[];
  // capability-gated
  listPhases?(): Promise<...>;
  setChecklistItem?(number: number, item: string, done: boolean): Promise<void>;
  link?(number: number, pr: { number: number; url: string }): Promise<void>;
}

interface TrackerRegistry {
  forProject(project: { id: string }): Promise<IssueTracker | null>;
  forProjectId(projectId: string): Promise<IssueTracker | null>;
}
```

`null` means the project has no reachable tracker: callers skip issue work, nothing throws.
Resolution is async because a project's forge may not be stored on it: Azure projects keep
`kind: "local"` with an Azure `origin`, so the registry reads the folder's git remote once and
caches the adapter.

### Capabilities

| Flag | Meaning | GitHub adapter (Phase 1) |
|---|---|---|
| `labels` | labels can be read and changed | on |
| `comments` | comments can be read and written | on |
| `stateReasons` | a close says why | on |
| `authorAssociation` | authors say how they relate | on |
| `hierarchy` | issues nest under a parent | off |
| `phases` | an ordered plan on issues | off |
| `dependencies` | issues block each other | off |
| `checklists` | checklist items can be ticked | off |
| `priority` | issues carry a priority | off |
| `nativePrLinking` | a PR body can close an issue | on |

The off flags are honest: GitHub has sub-issues, dependencies and milestones, but this adapter
neither reads nor writes them. An adapter that adds one turns its flag on in the same change.

### What stays GitHub-specific

Pull requests, checks, reviews, evidence, merges, reverts, branch updates and the PR half of
the work queue. They need a GitHub repository, and they stay in `GithubService` and the
factory's `FactoryGithub` port. `requiresGithub` splits into `requiresCodeHost` (PRs and
checks) and `requiresTracker` (issues) in Phase 2; a file that still says
`requiresGithub: true` keeps requiring both.

### Phase 1 shape versus the target shape

Phase 1 keeps the numeric issue id (`number: number`) that the projection, the factory item
store and every call site already use. `TrackerIssueRef` carries `key` (`#12`) next to it, and
`TrackerIssue` carries `tracker`, `externalId`, `key` and nullable lifecycle fields. Phase 2
makes the key the identity (methods take the key, `number` becomes nullable in earnest) with
the `tracker_issues` migration. This is deliberate: the Phase 1 claim is "GitHub behaviour is
unchanged and the seam compiles", not "every tracker shape is representable".

## 4. Migration path

### Phase 0: design (this document)

Agree the port, the capability set and the phases. Exit: upstream #720's design questions are
answered for this fork in #180.

### Phase 1: the port and the GitHub adapter (this PR)

- `packages/contracts/src/issue-tracker.ts`: capabilities, issue/ref/author shapes, the
  `IssueTracker` and `TrackerRegistry` interfaces.
- `apps/server/src/services/tracker/github-issue-tracker.ts`: the GitHub adapter, reusing
  `GithubService` (one Octokit client, the same projection writes).
- `apps/server/src/services/tracker/tracker-registry.ts`: project → adapter, cached;
  local-only projects get null.
- `GithubService` exposes the registry (`github-service.ts`), and `GithubFactoryPort`'s
  issue-side methods go through it (`factory/github-port.ts:288-336`): authors, commenters,
  create, label/unlabel, comment, close.
- A reusable contract suite (`apps/server/test/support/tracker-contract.ts`) run against the
  GitHub adapter over the fake client, plus a factory call-site test.

Behavior is unchanged: same API calls, same projections, same events. Exit: typecheck, lint,
the existing GitHub and factory suites, and the contract suite pass.

### Phase 2: the projection and the per-project setting

- Migrations: `github_issues` → `tracker_issues` (existing rows become GitHub issues keyed
  `#<number>`; new lifecycle columns start empty), and a nullable `projects.tracker`.
- `GithubIssue` generalised to `TrackerIssue` (`tracker`, `key`, `externalId`, nullable
  lifecycle); `IssueRef` replaces `GitHubIssueRef` on sessions and factory items; old
  payloads still parse.
- `TrackerSync` owns issue polling (the same `issue.*` events); `GithubSync` keeps PRs.
- `FactoryGithub` splits into `FactoryIssues` and `FactoryCodeHost`; the orchestration
  `GithubPort` becomes `IssuesPort` (PM tools included).
- `requiresGithub` splits into `requiresCodeHost` + `requiresTracker`, with back-compat.
- The work queue reads `tracker_issues` for its issue half.
- `check:tracker-kind` guard: fails when issue behaviour branches on `kind === "github"`
  outside the GitHub adapter, with code-host checks allowlisted and reasoned.
- Replay parity: an event log recorded before the migration rebuilds the same projections
  after it.

Exit: a project can point at a tracker by setting while GitHub stays the only adapter, and
nothing behaves differently for GitHub projects.

### Phase 3: the first non-GitHub adapter (itsaplan)

See §5. Exit: the adapter passes the shared contract suite and drives one factory item end
to end in the test harness.

### Phase 4: more adapters and lifecycle

GitLab, Gitea and BitBucket Issues (upstream #609, #682, #697), then GitHub's own lifecycle
features (sub-issues, milestones) behind their flags. Each is one adapter plus its capability
flags, with no change to the seam.

## 5. Phase 2 proposal: the itsaplan adapter (scope only)

itsaplan (https://github.com/croffasia/itsaplan) is the second tracker upstream names, and
the one this seam is being built for. This PR does not implement it.

Proposed scope:

- **Configuration**: per-project tracker `{ kind: "itsaplan", baseUrl, projectKey }`, with a
  token in `SecretStore` (never in transcripts). GitHub stays the code host, so a project can
  have an itsaplan tracker and a GitHub repository at once.
- **Keys and refs**: `PROJ-12` style keys; `number` null unless itsaplan exposes one, which is
  why Phase 2's key identity must land first.
- **Capabilities**: turn on `hierarchy`, `phases`, `dependencies`, `checklists` and
  `priority` where its API supports them; keep `nativePrLinking` only if its issues can be
  closed by a GitHub PR body, otherwise link from the adapter (`link`).
- **Sync**: poll issues changed since a cursor, map to the same `issue.*` events, keep the
  silent first import. Comments map to `issue.commented`.
- **Writes**: create, comment, label (or its equivalent), status started/completed/canceled,
  checklist item.
- **Tests**: the shared contract suite (with phases/checklists/dependencies on and off where
  optional), plus one end-to-end factory item in a test tracker.

Open questions for the Phase 2 design: its API's auth and rate limits, whether it has
webhooks, how its phases map to `phase`, and whether PR links are native.

## 6. Adopt or reject from upstream #699 (fork #217)

Upstream #699 is the full implementation of this seam (16.7k lines, 150 files) and is MIT,
like this fork. Fork #217 tracks the comparison. Decisions:

| #699 design point | Decision | Why |
|---|---|---|
| `IssueTracker` + capability flags + registry, read by callers | **Adopt now** | It is the seam this PR implements. |
| `TrackerIssue` generalises `GithubIssue` with `tracker`, `key`, `externalId`, nullable lifecycle | **Adopt the fields now; the alias later** | Phase 1's `TrackerIssue` carries them; the `GithubIssue` alias and the projection rename need Phase 2's migration. |
| A reusable tracker contract suite every adapter passes | **Adopt now** | `test/support/tracker-contract.ts`; a second adapter runs it unchanged. |
| `TrackerSync` owns issue polling, `GithubSync` keeps PRs | **Adopt in Phase 2** | It moves the projection and the event diff; Phase 1 keeps sync untouched so GitHub parity is provable. |
| `FactoryIssues` / `FactoryCodeHost` split, `IssuesPort` | **Adopt in Phase 2** | The split follows the DTO and PM-tool migration; Phase 1 already routes the issue methods through the tracker. |
| Project `tracker` config, `IssueRef` on sessions | **Adopt in Phase 2** | Needs the settings and DB migrations. |
| `requiresGithub` → `requiresCodeHost` + `requiresTracker` | **Adopt in Phase 2** | Back-compat matters; it belongs with the settings change. |
| `check:tracker-kind` guard script | **Adopt in Phase 2** | Today's remaining `kind === "github"` checks are mostly code-host checks; the allowlist is only honest once the issue half moved. |
| `TestTracker` in-memory adapter | **Reject for this PR** | The brief for #180 says no second tracker backend in this slice; it returns with the adapter-author docs. |
| Replay parity test with a recorded event log | **Adopt in Phase 2** | It guards the migration, which is Phase 2. |
| Adapter-author documentation for trackers | **Adopt in Phase 3** | It documents an adapter that does not exist yet here. |

## 7. Testing

Phase 1:

- **Contract conformance** (`apps/server/test/tracker-contract.test.ts`, suite in
  `test/support/tracker-contract.ts`): registry resolution, capability schema, viewer,
  create/list/get, comment + labels, status transitions, authors/commenters, closing keyword
  and parsing, URL. Run through the port only, over the fake GitHub client.
- **Port usage across migrated call sites**: the factory port's issue writes
  (`createIssue`, `comment`, `labelIssue`, `closeIssue`) land in the fake GitHub through
  `IssueTracker`.
- **Existing suites**: `github-sync`, `github-work-queue`, `github-tools`, `github-checks`,
  `github-pr-files`, `github-notices`, `github-sync-pacing`, and representative factory suites
  (`factory-flow`, `factory-split`, `factory-classify`, `factory-lessons-trust`,
  `factory-diff-key`) pass unchanged.

Phase 2 adds the replay parity test, the guard script's own test, and a `TestTracker`
end-to-end test. Phase 3 adds the itsaplan adapter to the same contract suite.

## 8. Non-goals of this PR

- No second tracker backend (no itsaplan here).
- No database migration, no `tracker_issues` table, no project setting.
- No change to sync, the work queue, the digest, the PM tools or PR linkage behavior.
- No upstream posting: fork only.

[#180]: https://github.com/MylesThePro1/codeden/issues/180
[#217]: https://github.com/MylesThePro1/codeden/issues/217
[#265]: https://github.com/MylesThePro1/codeden/issues/265
[#699]: https://github.com/leonvanzyl/codeden/pull/699
[leonvanzyl/codeden#720]: https://github.com/leonvanzyl/codeden/issues/720
