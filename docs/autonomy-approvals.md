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
