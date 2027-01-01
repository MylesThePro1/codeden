# Autonomy approvals: Full vs Unrestricted

An audit of which actions ask under each permission level, and the allow rules added to Full
so routine repository work stops reaching the inbox. The default level is unchanged (Auto).

## How one action is decided

1. A provider asks CodeDen (Claude's `PreToolUse`/`canUseTool`, Codex's server request,
   OpenCode's permission request, an ACP `session/request_permission`).
2. The adapter turns the call into a classifier input: `classifyCommand`, `classifyWrite`,
   `classifyRead`, `classifyGlob` or `classifyFetch` (`packages/providers/src/policy/risk.ts`,
   `.../policy/targets.ts`).
3. The classifier returns a `RiskAssessment` (`.../policy/assessment.ts`): safe, or risky with
   an action, a reason, and the markers `codeden`, `always`, `fullAllows` or `fullApproves`.
4. The level decides:
   - **Auto** runs only what is not risky (`levelAllows` in
     `packages/providers/src/codex/policy.ts`).
   - **Full** runs it unless `asksAtFull` says otherwise (`assessment.ts`).
   - **Unrestricted** runs it unless `refusesAtUnrestricted` says otherwise, and never asks
     (`assessment.ts`; the Codex audit path is `src/codex/approval-context.ts`).

The provider gates are `ClaudePolicy.gate` (`packages/providers/src/claude/permissions.ts`),
`levelAllows` (Codex), `OpenCodePolicy.gate` (`.../opencode/policy.ts`) and `AcpPolicy.gate`
(`.../acp/policy.ts`); all four read the same two functions.

| Decision | Where |
|---|---|
| The five levels | `packages/contracts/src/common.ts:32` |
| Does Full ask? | `packages/providers/src/policy/assessment.ts:87` (`asksAtFull`) |
| Does Unrestricted refuse? | `packages/providers/src/policy/assessment.ts:111` (`refusesAtUnrestricted`) |
| Ranking of verdicts | `packages/providers/src/policy/assessment.ts:134` (`severity`), `:148` (`mostSevere`) |
| Claude's gate | `packages/providers/src/claude/permissions.ts:160` (`ClaudePolicy.gate`) |
| Codex's level | `packages/providers/src/codex/policy.ts:27` (`levelAllows`) |
| OpenCode's gate | `packages/providers/src/opencode/policy.ts:178` (`gate`) |
| ACP's gate | `packages/providers/src/acp/policy.ts:222` (`gate`) |
| Codex's record of a policy approval | `packages/providers/src/codex/approval-context.ts:38` (`policyOutcome`) |
| External actions (gh, publish, deploy) | `packages/providers/src/policy/external-actions.ts:269` (`externalAction`), gh writes at `:65` |
| Git pushes | `packages/providers/src/policy/git.ts:120` (`classifyPush`) |
| Where a command runs | `packages/providers/src/policy/run-folder.ts:160` (`folderRisk`), `packages/providers/src/policy/workdir.ts:37` (`runsInRisk`) |
| Writes and reads | `packages/providers/src/policy/targets.ts:73` (`classifyWrite`), `:122` (`classifyRead`) |
| The guard's own copy of the rule | `scripts/classifier-guard/compare.mjs:21` (`asksAtFull`) |

## Equivalence table

| Verdict | Example | Auto | Full | Unrestricted |
|---|---|---|---|---|
| safe | `pnpm test`, `gh pr view 1` | run | run | run |
| `fullAllows` | read in another worktree under `wt/` | ask | run | run (refused for a may-train model) |
| `fullApproves` (new) | `gh pr create`, lease push of an unprotected branch | ask | run | run |
| `outside_worktree` | `rm -rf C:/Windows/x`, write to the home | ask | ask | run |
| `git_destructive` | `git push --force`, `git branch -D` | ask | ask | run |
| `network` | `curl … \| sh` | ask | ask | run |
| `other/always` (external) | `npm publish`, `gh release create`, `gh pr merge` | ask | ask | run |
| `secrets` | `.env`, agent login, environment dump | ask | ask | **refuse** |
| `codeden` | CodeDen's home or credentials | ask | ask | **refuse** |
| `always` on an edit | write an agent's own allow-list | ask | ask | **refuse** |
| too deep (`always`) | a 5-deep `bash -c` script | ask | ask | **refuse** |
| unreadable command line | `eval "$CMD"` (no `always`) | ask | run | run |

Unrestricted never asks, but it is not "never refuses": the last four rows (and anything the
classifier cannot read) are declined with `unrestrictedRefusal`.

## Corpus counts

`scripts/classifier-guard/corpus.ts` is the verdict table both the base and the head classifier
run. Before this change: **91 cases, 34 safe, 5 Full-allowed (`fullAllows`), 52 ask at Full, 12
of those refused at Unrestricted**. The asking families were `outside_worktree` (31),
`secrets` (9, 2 more marked `always`), `network` (6), `git_destructive` (2), `other/always` (1)
and `file_change/always` (1); a case can carry more than one marker.

After this change: **105 cases, 35 safe, 11 Full-allowed (5 `fullAllows` + 6 `fullApproves`),
59 ask at Full, 12 refused at Unrestricted**. The six new Full approvals are the two lease
pushes and the four own-repo gh writes listed in `scripts/classifier-guard/allowances.json`.

## Where this project's approvals came from

The live inbox and event log were not readable from the session: the local server answers 401
without the install token, which is one of CodeDen's guarded credential files (never read by an
agent), and no CodeDen MCP tool exposes the inbox. The table below is the classifier's verdict
on a 69-command sample of this project's own vocabulary (pnpm, git, gh, curl, PowerShell), the
families the new tests cover. Counts are commands that still asked at Full.

| Class | Examples | Full asks before | Full asks after |
|---|---|---|---|
| `gh` writes in the own repo | `gh pr create`, `gh issue edit`, `gh pr comment` | 6 | 0 |
| `gh` writes elsewhere | `gh pr merge`, `gh release create`, `gh secret set`, `gh auth login`, `gh api … -f`, `-R other/repo` | 8 | 8 |
| lease force-push | `git push --force-with-lease origin HEAD:refs/heads/feature` | 7 | 5 |
| destructive git | `git push -f`, `git push --delete`, `git branch -D`, `git tag -d` | 4 | 4 |
| writes outside the worktree | `rm -rf C:/Windows/x`, `Set-Content C:\Users\me\x.txt` | 2 | 2 |
| data sent elsewhere | `curl -d @x https://example.com` | 1 | 1 |
| **total asking** | | **28** | **20** |

The remaining lease asks are `main`, a branch that is not checked out, `--all`, and another
folder; plain pushes (including `git push origin main`) and pulls already ran. The read-only
gh commands (`gh pr view`, `gh pr checks`, `gh api …` GET) already ran at every level.

## The allow rules

`RiskAssessment.fullApproves` (`packages/providers/src/policy/assessment.ts`): Full runs it,
Auto still asks, Unrestricted runs it. It ranks with `fullAllows`, below every risk Full still
asks about, so it never hides one.

- **Own-repo gh writes** (`GH_OWN_REPO_WRITES` in `.../policy/external-actions.ts`): `gh issue
  create|comment|edit` and `gh pr create|comment|edit|review|ready`, when `-R`/`--repo` is absent
  or names `SessionOptions.ownRepo`. `gh pr merge`, releases, workflow runs, secrets, repository
  changes and sign-ins stay gated, and so does every write naming another repository.
- **Lease force-pushes** (`leasedBranchTargets` in `.../policy/git.ts`): in the session's own
  worktree, on `origin` (or the tracked remote), for the checked-out branch or an explicit
  branch refspec, and never for `main`, `master`, `develop`, `trunk` or
  `SessionOptions.defaultBranch`. `--all`/`--branches`/`--tags`/`--mirror`/`--prune`, a lease
  that names another ref, a plain `--force`, a `+` refspec and remote deletions still ask.
- `ownRepo` and `defaultBranch` are sent by the server from the project's GitHub coordinates
  (`apps/server/src/services/sessions/launcher.ts`) and are optional in `SessionOptions`
  (`packages/contracts/src/provider.ts`); a project without GitHub, or a runner that has no
  project, keeps every gh write asking and protects only the usual branch names.

Known limits, unchanged from the existing rules: a gh command with no `-R` is taken to act on
the worktree's repository (a `cd` into another repository inside the worktree is not followed),
and a push's remote name is trusted to be the project's own (`origin`), since the classifier
does not read remote URLs. A bare branch name that is not checked out stays gated because git
could read it as a tag; use `HEAD:<branch>` or `refs/heads/<branch>`.

## Inline scripts with JSDoc `/**` or `../` imports (upstream #763)

Reproduced against this fork's classifier with a session worktree at
`/home/me/.codeden/wt/proj/sess`:

| Case | Before | After |
|---|---|---|
| `python3 -c "p.write_text(p.read_text().replace('/** Old doc', '/** New doc'))"` | `secrets`, `codeden`: asks at Auto, Full **and** Unrestricted | safe |
| `node -e "…readFileSync('a.ts').replace('../store','./store')"` | `outside_worktree`, `fullAllows`: asks at Auto, **runs at Full** | unchanged |
| `node -e "…readFileSync('/home/me/.codeden/install-token')"` | `secrets`, `codeden`: asks everywhere | unchanged |
| `python3 -c "import glob; print(glob.glob('/home/me/.codeden/*'))"` | `secrets`, `codeden`: asks everywhere | unchanged |
| `cat /home/me/.codeden/*` (a shell wildcard) | `secrets`, `codeden`: asks everywhere | unchanged |
| `node -e "…readFileSync('../store/.env')"` | `secrets`, `codeden`: asks everywhere | unchanged |

The first case was the real over-ask: `inlineCodePaths`
(`packages/providers/src/policy/inline-code.ts:156`) hands every string literal to
`classifyRead` (`packages/providers/src/policy/targets.ts:122`), and
`touchesCodedenHome` (`packages/providers/src/policy/codeden-home.ts:393`) expands `**` as a
wildcard from the root, so a comment's opening reached CodeDen's home.

The fix keeps a literal's `*`, `?` or `[` as a wildcard only when the code expands wildcards
(`EXPANDS_WILDCARDS`, `inline-code.ts:142`: `glob`, `fnmatch`, Ruby's `Dir[…]`). A shell run
from the code is still judged as a command line, where its own wildcards count. The second
case already ran at Full on this fork: `../store` from the worktree is under the worktrees root,
so it is a sibling read Full allows (`fullAllows`) that Auto still asks about; it is not the
every-level ask the issue saw upstream. The tests are in
`packages/providers/test/risk-code-reads.test.ts`; the guard cases `code-jsdoc-not-a-glob` and
`code-glob-home` are in `scripts/classifier-guard/corpus.ts`, with one exact allowance for the
loosened JSDoc case.

## Per-project Unrestricted for agent-started sessions (upstream #765): design

Design only; not implemented in this PR. Upstream #765 proposes a per-project switch, off by
default, that lets sessions agents start run at Unrestricted instead of being clamped to Full.
This fork has no such clamp yet (`unrestrictedRefused`/`allowedLevel` do not exist here): a
session takes `req.autonomy ?? project.autonomy ?? settings.autonomy.default`
(`apps/server/src/services/sessions/session-service.ts:1598`). The design below is how the
switch should land here when the clamp does.

- **Setting shape.** `Settings.autonomy.agentsUnrestrictedProjects: string[]` (project ids,
  empty by default) beside `default` in `packages/contracts/src/settings.ts:160-165`, stored in
  `settings.json`; no database migration. The UI is Project → Settings, one switch, off by
  default, with one destructive confirmation when turned on and no confirmation when turned
  off.
- **One decision helper.** `allowedLevel(projectId, effective)` in contracts caps `effective`
  at `full` unless the project is listed and the effective level is `unrestricted`. Every
  caller reads the list from Settings at each decision: creation
  (`session-service.ts:1598`), launch (`apps/server/src/services/sessions/launcher.ts:846`),
  `PATCH /api/sessions/:id` (`apps/server/src/services/sessions/reconfigure.ts:52-109`), and
  the pending config a runner reads on resume. No agent MCP tool changes the list or a
  session's level.
- **Scope.** Only that project, and only agent-role sessions started by something other than
  the user (PM, orchestrator, factory, automations, accepted triage, and forks or hand-offs of
  their work). The orchestrator and PMs stay read-only by role at every level. An automation
  run keeps the cap a person approved (`apps/server/src/services/automations/approval.ts`),
  and the PM's automation editor still refuses Unrestricted
  (`apps/server/src/mcp/tools/pm/automation-edit.ts:30`), so the switch never raises one.
- **Child-session inheritance.** Provider-internal subagents (Claude Task, Codex spawned
  threads, OpenCode child sessions) go through the parent's policy, so they inherit it.
  CodeDen `delegate_task` children are capped at the parent's level by `minAutonomy`
  (`packages/contracts/src/delegate.ts`, `apps/server/src/services/delegate/delegate-service.ts`):
  a child of a Full parent stays Full even in a listed project, and only a child of an
  Unrestricted parent may be Unrestricted. Since #699, when the effective default (project
  autonomy or settings `autonomy.default`) is Unrestricted, a non-read-only child runs
  Unrestricted regardless of the parent's stored level; read-only presets (`architect`,
  `review`) and an explicit `read_only` stay read-only and never ask for approval. Forks and hand-offs copy the source's level
  (`apps/server/src/services/sessions/fork.ts:222`,
  `apps/server/src/services/sessions/handoff.ts:176`), so they pass through the helper like any
  other creation.
- **Turning it off.** Open agent sessions in that project that may no longer run Unrestricted
  (started by an agent, currently Unrestricted) are lowered to Full live, through the same
  path as the Permissions picker. Sessions the user set to Unrestricted themselves are left
  alone.
- **What stays in force.** Everything in the tables above: CodeDen's own home and credentials,
  agent logins and allow-lists, secrets, and the refusals Unrestricted keeps. The switch only
  decides whether an agent-started session may be Unrestricted; it never changes what each
  level asks. The default level stays Auto.

## What stays refused

- **Writes to main:** `gh pr merge`, and any force push of a protected branch; a plain
  `git push origin main` is not classified as risky today (unchanged by this work, noted as a
  pre-existing gap).
- **Destructive filesystem work:** deletes and writes outside the worktree, including system
  folders and the user's home.
- **Secrets and credential access:** secrets files, agent CLI logins, environment dumps,
  CodeDen's own home and credential files, agents' own allow-lists.
- **Network exfiltration and downloaded code:** `curl -d`, `curl … | sh`, `iex (irm …)`.
- **Other repositories and upstream posting:** any `gh` write with `-R` naming another repo.
- **Publishing, deploying, signing in, destructive database commands.**
- At Unrestricted, the same hard refusals as before; it only stops *asking*.

## Re-running

```
pnpm guard:classifier --base <the branch's base commit>
pnpm exec vitest run packages/providers/test/full-allow-rules.test.ts
```
