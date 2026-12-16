import { randomUUID } from "node:crypto";
import {
  ACTIVE_SESSION_STATUSES,
  checkLabel,
  checksOf,
  type GithubPr,
  githubPrId,
  MERGE_FIX_MAX_ROUNDS,
  MERGE_FIX_PROTECTED_RULES,
  MERGE_FIX_STEP_LABELS,
  type MergeFixProtectedStop,
  type MergeFixReport,
  type MergeFixRun,
  MergeFixRun as MergeFixRunSchema,
  type MergePrRequest,
  type MergePrResponse,
  mergeFixIsActive,
  mergeFixProtectedStop,
  type Project,
  type RawEventEnvelope,
  type Session,
  type StartSessionRequest,
  type StartSessionResponse,
} from "@codeden/contracts";
import { desc, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import { readProjectConfig } from "../projects/project-config";
import type { ProjectService } from "../projects/project-service";
import { type RunnerDeps, runnerForSession } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import { sessionWorkdir } from "../sessions/workdir";

/** The GitHub calls a merge-fix run needs (the owner merge rail it must not bypass). */
export interface MergeFixGithubPort {
  getPrStatus(projectId: string, number: number): Promise<GithubPr>;
  mergePr(prId: string, req: MergePrRequest): Promise<MergePrResponse>;
  commentOnIssue(projectId: string, number: number, body: string): Promise<unknown>;
}

/** Starting/following up fixer sessions, through the normal session rails. */
export interface MergeFixSessionPort {
  start(req: StartSessionRequest): Promise<StartSessionResponse>;
  send(sessionId: string, text: string): Promise<unknown>;
}

export interface MergeFixDeps extends RunnerDeps {
  db: Db;
  store: EventStore;
  repo: SessionRepo;
  projects: Pick<ProjectService, "get">;
  github: MergeFixGithubPort;
  /** Absent only in tests that never start a fixer; a click then records an aborted run. */
  sessions?: MergeFixSessionPort;
  now?: () => Date;
  log?: (message: string) => void;
}

const TERMINAL_SESSION_STATUSES = new Set(["completed", "failed", "stopped"]);
/** Newest merge-fix events read back when the in-memory indexes are cold (restart). */
const SCAN_LIMIT = 1000;
const DETAIL_MAX = 600;

function clip(text: string, max = DETAIL_MAX): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function failingCheckName(pr: GithubPr): string | null {
  const failed = pr.checks.checks.find(
    (c) => c.conclusion === "failure" || c.conclusion === "timed_out",
  );
  return failed?.name ?? null;
}

/** A push refusal for a fixer session: the HTTP-ish code and the owner/agent-facing message. */
export interface MergeFixPushRefusal {
  code:
    | "merge_fix_protected"
    | "merge_fix_pr_closed"
    | "merge_fix_unresolved"
    | "merge_fix_detection_failed";
  message: string;
}

/** Porcelain XY codes that mean a path is unmerged (still conflicted) in the index. */
function isUnmergedStatus(status: string): boolean {
  return status.includes("U") || status === "AA" || status === "DD";
}

/** The fixer brief: merge (preferred), union bias, the stop-list, frozen checks, disclose force-pushes. */
export function mergeFixPrompt(pr: GithubPr, base: string, checkCommands: string[]): string {
  const stops = MERGE_FIX_PROTECTED_RULES.map((r) => `- ${r.label}`).join("\n");
  const checks =
    checkCommands.length > 0
      ? [
          "Run these project checks, exactly as written (they were frozen from the main checkout; never edit `.codeden/project.json` to change them):",
          ...checkCommands.map((c) => `- \`${c}\``),
        ].join("\n")
      : "This project defines no checks in `.codeden/project.json`; run typecheck/lint for the areas you touch.";
  return [
    `**Fix the merge conflicts of pull request #${pr.number}** (${pr.url}): **${pr.title}**. The owner clicked Merge and GitHub reported conflicts with \`${base}\`, so CodeDen started you as the one fixer session for this PR. Do only this job.`,
    "",
    `You are in a fresh worktree on the PR's branch \`${pr.headBranch}\`. Fetch, then merge the latest \`origin/${base}\` into it: merging is preferred because it rewrites no history. Rebase onto \`origin/${base}\` only if merging is impossible; if you rebase you will force-push, so first call \`report_merge_fix\` with \`forcePushed: true\` — a force-push is always disclosed on the PR and in the UI, never silent.`,
    "",
    "Resolve conflicts keeping both sides' intent. Resolution bias: union both sides for additive registries (imports, container wiring, panel lists, exports); never silently drop either side's feature. Change nothing beyond what the conflicts and their fallout need.",
    "",
    `**Hard stops — stop before pushing if any conflict touches:**\n${stops}`,
    "",
    "If a conflicted path is on that stop-list: call `report_merge_fix` with every conflicted path you saw, run `git merge --abort` (or `git rebase --abort`), confirm `git status` is clean with no conflict markers, push nothing, and call `finish` with outcome `blocked`, naming the protected files. CodeDen also refuses a push from a fixer session whose stop was reported.",
    "",
    "Report progress with `report_merge_fix` as real steps happen (merging, resolving with the conflicted paths, running checks, pushing), including the failing check's command/name when checks are red. Conflicts needing the owner's judgment go through your normal questions/approvals, not silent guesses.",
    "",
    checks,
    "",
    `Push only with \`create_pull_request\` (it updates #${pr.number}; don't open another pull request), only once the merge is complete, no conflict markers remain and the checks pass. CodeDen then retries the owner's merge through the normal gates — you never merge the PR yourself. You get at most ${MERGE_FIX_MAX_ROUNDS} rounds in total; CodeDen sends any further round as a follow-up naming the failing check.`,
    "",
    "End by calling `finish`: name every conflicted file, the checks you ran and how they went, and whether you force-pushed. If you abort, the branch must be exactly as it was on GitHub, the worktree clean.",
  ].join("\n");
}

/** A follow-up round's brief (bounded rounds: the server counts them, see `attempts`). */
function followUpPrompt(run: MergeFixRun, why: string): string {
  return [
    `**Merge-fix round ${run.attempts} of ${run.maxRounds}** for pull request #${run.prNumber}: ${why}`,
    "",
    `You are still the one fixer session for this PR, on \`${run.headBranch}\`. Keep the same rules: merge \`origin/${run.baseBranch}\` (preferred), union both sides for additive registries, stop and abort cleanly before pushing if a conflict touches a protected path (migrations, \`docs/DESIGN.md\`, \`packages/contracts/src/**\`), and push only through \`create_pull_request\` once checks pass. Report the failing check with \`report_merge_fix\` when checks are red, and disclose any force-push there first.`,
    "",
    "When done, call `finish` again naming the conflicted files, the checks and their results, and whether you force-pushed.",
  ].join("\n");
}

/**
 * Autogo merge-conflict fixing (#130). The owner's Merge click on a conflicting PR records
 * intent here: one fixer run per PR (the `pr:<n>` work-key rail joins or queues behind work
 * already owning the branch — never two fixers racing), projected from `merge_fix.updated`
 * events (the latest event per PR is the run; no extra table). The fixer is a normal agent
 * session on the PR branch; this service owns only the run's recorded state, the protected
 * stop before any push, the bounded rounds, and retrying the merge through the existing
 * GitHub rail once the PR is clean and its checks are green.
 */
export class MergeFixService {
  private readonly byId = new Map<string, MergeFixRun>();
  private readonly byPr = new Map<string, MergeFixRun>();
  private readonly bySession = new Map<string, string>();
  private loaded = false;
  private unsubscribe: (() => void) | undefined;
  /** Settle keys already handled (`runId:resultAt|status`), so one finish settles once. */
  private readonly settled = new Set<string>();
  private readonly advancing = new Set<string>();

  constructor(private readonly deps: MergeFixDeps) {}

  start(): void {
    this.unsubscribe ??= this.deps.store.subscribe((batch) => this.onEvents(batch));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  // ---------------------------------------------------------------- reads

  /** The latest run for a PR, or null when no merge click ever started one. */
  latestForPr(projectId: string, number: number): MergeFixRun | null {
    this.ensureLoaded();
    return this.byPr.get(prKey(projectId, number)) ?? null;
  }

  /** The run a session fixes for (its latest snapshot), or null when it is no fixer. */
  runForSession(sessionId: string): MergeFixRun | null {
    this.ensureLoaded();
    const runId = this.bySession.get(sessionId);
    return runId ? (this.byId.get(runId) ?? null) : null;
  }

  /** True when this session's run reported a protected stop (the push gate's reason). */
  protectedStopForSession(sessionId: string) {
    return this.runForSession(sessionId)?.protectedStop ?? null;
  }

  // ---------------------------------------------------------------- trigger

  /**
   * The owner's Merge click on a conflicting PR: join the live run (a second click while one
   * runs is a no-op returning it), queue behind a branch another session owns, or start the
   * one fixer session. The run is recorded before the session starts, so the click is visible
   * (and deduplicated) from the first moment.
   */
  async requestFix(pr: GithubPr, req?: MergePrRequest): Promise<MergeFixRun> {
    this.ensureLoaded();
    const live = this.latestForPr(pr.projectId, pr.number);
    if (live && mergeFixIsActive(live)) return live;

    const now = this.nowIso();
    const run: MergeFixRun = {
      id: `mergefix-${randomUUID()}`,
      projectId: pr.projectId,
      prNumber: pr.number,
      pr: { number: pr.number, url: pr.url, state: pr.state },
      headBranch: pr.headBranch,
      baseBranch: pr.baseBranch,
      state: "fixing",
      step: "fetching",
      conflictedPaths: [],
      protectedStop: null,
      reason: null,
      reasonDetail: null,
      failingCheck: null,
      forcePushed: false,
      attempts: 1,
      maxRounds: MERGE_FIX_MAX_ROUNDS,
      sessionId: null,
      blockedBySessionId: null,
      settledResultAt: null,
      mergeMethod: req?.method ?? "squash",
      commitTitle: req?.commitTitle ?? null,
      commitMessage: req?.commitMessage ?? null,
      startHeadSha: pr.headSha,
      startedAt: now,
      updatedAt: now,
      endedAt: null,
    };
    this.save(run);

    const blocked = this.blockerFor(pr);
    if (blocked.join) {
      run.sessionId = blocked.join.id;
      // The joined session's earlier result is history, not this run's first round (#149 review):
      // consuming it as fresh would spend a follow-up round before the brief even runs.
      run.settledResultAt = blocked.join.result?.at ?? null;
      this.save(run);
      const prompt = mergeFixPrompt(pr, pr.baseBranch, this.checkCommands(pr.projectId));
      try {
        await this.deps.sessions?.send(blocked.join.id, prompt);
      } catch (error) {
        return this.finish(run, {
          state: "aborted",
          reason: "fixer_failed",
          reasonDetail: `The session already on this work could not be asked to fix it: ${clip(errorMessage(error))}`,
        });
      }
      return this.save(run);
    }
    if (blocked.queued) {
      run.state = "queued";
      run.step = "queued";
      run.reason = "branch_in_use";
      run.reasonDetail = blocked.queued.detail;
      // The blocker is not the fixer: it never lands in bySession, so it cannot report, push
      // or settle as this run's session.
      run.blockedBySessionId = blocked.queued.sessionId;
      return this.save(run);
    }
    return this.launch(run, pr);
  }

  /** Start the fixer session for a run (also used when a queued run's blocker clears). */
  private async launch(run: MergeFixRun, pr: GithubPr): Promise<MergeFixRun> {
    const sessions = this.deps.sessions;
    if (!sessions) {
      return this.finish(run, {
        state: "aborted",
        reason: "fixer_failed",
        reasonDetail: "No session starter is configured, so no fixer session could start.",
      });
    }
    const prompt = mergeFixPrompt(pr, pr.baseBranch, this.checkCommands(pr.projectId));
    const baseReq: StartSessionRequest = {
      projectId: pr.projectId,
      role: "agent",
      purpose: `Fix the merge conflicts of #${pr.number}`,
      workKey: `pr:${pr.number}`,
      title: `Fix conflicts of #${pr.number}: ${pr.title}`.slice(0, 200),
      startedBy: { kind: "user" },
      workspace: {
        mode: "worktree",
        branch: pr.headBranch,
        baseRef: `origin/${pr.headBranch}`,
        fetch: true,
      },
      input: { text: prompt, attachments: [], from: "codeden" },
    };
    try {
      const res = await sessions.start(baseReq);
      if (res.status === "started" || res.status === "queued") {
        run.sessionId = res.sessionId;
        run.state = res.status === "queued" ? "queued" : "fixing";
        run.step = res.status === "queued" ? "queued" : "fetching";
        run.reason = null;
        run.reasonDetail = null;
        return this.save(run);
      }
      if (res.status === "conflict") {
        const existing = res.existing.find((w) => w.sessionId);
        if (!existing?.sessionId) {
          run.state = "queued";
          run.step = "queued";
          run.reason = "branch_in_use";
          run.reasonDetail = `${existing?.workKey ?? "work"} is already running for this pull request.`;
          run.blockedBySessionId = existing?.sessionId ?? null;
          return this.save(run);
        }
        const joined = await sessions.start({
          ...baseReq,
          conflict: { resolution: "join", sessionId: existing.sessionId },
        });
        run.sessionId = joined.status === "joined" ? joined.sessionId : existing.sessionId;
        run.settledResultAt = this.deps.repo.find(run.sessionId)?.session.result?.at ?? null;
        return this.save(run);
      }
      return this.finish(run, {
        state: "aborted",
        reason: "fixer_failed",
        reasonDetail: `The fixer session did not start (${res.status}).`,
      });
    } catch (error) {
      return this.finish(run, {
        state: "aborted",
        reason: "fixer_failed",
        reasonDetail: clip(`The fixer session could not start: ${errorMessage(error)}`),
      });
    }
  }

  // ---------------------------------------------------------------- agent reports

  /**
   * A fixer session's report (`report_merge_fix`): merge its conflicted paths into the run
   * and re-check them against the stop-list here — a protected path ends the run before any
   * push, whatever the session does next. A first force-push is disclosed on the PR.
   */
  async report(sessionId: string, report: MergeFixReport): Promise<MergeFixRun | null> {
    const run = this.runForSession(sessionId);
    if (!run) return null;
    // A terminal run is history: a late report never rewrites it.
    if (!mergeFixIsActive(run)) return run;
    const next: MergeFixRun = { ...run };
    if (report.step && next.step !== "done") next.step = report.step;
    if (report.conflictedPaths) {
      next.conflictedPaths = [...new Set([...next.conflictedPaths, ...report.conflictedPaths])];
    }
    if (report.failingCheck !== undefined) next.failingCheck = report.failingCheck;
    const stop = mergeFixProtectedStop(next.conflictedPaths);
    next.protectedStop = stop;
    if (stop && mergeFixIsActive(next)) {
      next.state = "still_conflicting";
      next.reason = "protected";
      next.reasonDetail = clip(report.note ?? stop.rules.join("; "));
      next.endedAt = this.nowIso();
      this.save(next);
      return next;
    }
    if (report.forcePushed && !next.forcePushed) {
      next.forcePushed = true;
      this.save(next);
      await this.commentForcePush(next);
      return this.byId.get(next.id) ?? next;
    }
    return this.save(next);
  }

  /** Record a force-push the server rail itself performed (create_pull_request's lease retry). */
  async noteForcePushed(sessionId: string): Promise<void> {
    const run = this.runForSession(sessionId);
    if (!run || run.forcePushed || !mergeFixIsActive(run) || run.state !== "fixing") return;
    this.save({ ...run, forcePushed: true });
    await this.commentForcePush(run);
  }

  /** A fixer pushed through `create_pull_request`: the push is real, recorded state. */
  notePushed(sessionId: string): void {
    const run = this.runForSession(sessionId);
    if (!run || !mergeFixIsActive(run) || run.protectedStop) return;
    if (run.step === "retrying_merge") return;
    this.save({ ...run, step: "pushing" });
  }

  /**
   * Independent conflict enumeration (not the fixer's prose, not a diff): paths still
   * unmerged in the index, plus the *actual* conflict set of merging the run's start head
   * into the current base, computed by `git merge-tree` on the runner. A protected path
   * changed cleanly on one or both sides merges by normal semantics with no fixer judgment,
   * so it is not a candidate; only a protected path git would actually conflict on — both-
   * sided content, modify/delete, rename, or a one-sided resolution git still flags — stops
   * the run (#149 recheck: scope to actual conflicts, not touched sets).
   *
   * Fail-closed (#149 delta): if the enumeration cannot run — runner down, refs missing,
   * worktree gone — `failure` carries the error instead of silently narrowing detection to
   * unmerged paths only. Callers stop the run: without an enumeration CodeDen cannot prove
   * no protected path conflicts, so nothing may push.
   */
  private async worktreeInspection(
    run: MergeFixRun,
    session: Session,
  ): Promise<{ unmerged: string[]; conflicted: string[]; failure: string | null }> {
    if (session.worktreeRemovedAt) {
      return { unmerged: [], conflicted: [], failure: "the fixer worktree was removed" };
    }
    let cwd: string;
    try {
      cwd = sessionWorkdir(session);
    } catch (error) {
      return { unmerged: [], conflicted: [], failure: errorMessage(error) };
    }
    const runner = runnerForSession(this.deps, session.id);
    const unmerged: string[] = [];
    let failure: string | null = null;
    try {
      const status = await runner.request({ name: "git.status", cwd }, 30_000);
      for (const file of status.files) if (isUnmergedStatus(file.status)) unmerged.push(file.path);
    } catch (error) {
      failure = `git status: ${errorMessage(error)}`;
    }
    let conflicted: string[] = [];
    if (!run.startHeadSha) {
      failure ??= "the PR head at the merge click is unknown";
    } else {
      try {
        const out = await runner.request(
          {
            name: "git.conflicts",
            cwd,
            baseRef: `origin/${run.baseBranch}`,
            headRef: run.startHeadSha,
          },
          120_000,
        );
        conflicted = out.paths;
      } catch (error) {
        failure = `git merge-tree: ${errorMessage(error)}`;
      }
    }
    return { unmerged, conflicted, failure };
  }

  /** End a run because conflict enumeration failed: loud, visible, and nothing pushes. */
  private detectionFailed(run: MergeFixRun, failure: string): MergeFixRun {
    return this.finish(run, {
      state: "still_conflicting",
      reason: "detection_failed",
      reasonDetail: clip(
        `Could not enumerate the actual merge conflicts (${failure}): CodeDen cannot prove no protected path conflicts, so the run stopped without pushing.`,
      ),
      step: run.step === "done" ? run.step : "resolving",
    });
  }

  /**
   * Record server-detected paths on the run. The stop-list is evaluated over the actual
   * conflict set (unmerged index paths plus merge-tree's enumeration), never over a touched
   * set: a protected path that merged cleanly is not a candidate and is not recorded.
   * Every enumerated conflict is recorded as conflicted — it really is one.
   */
  private recordDetected(
    run: MergeFixRun,
    unmerged: string[],
    conflicted: string[],
  ): { run: MergeFixRun; stop: MergeFixProtectedStop | null } {
    const stop =
      mergeFixProtectedStop([...run.conflictedPaths, ...unmerged, ...conflicted]) ??
      run.protectedStop ??
      null;
    const mergedPaths = [...new Set([...run.conflictedPaths, ...unmerged, ...conflicted])];
    const changed =
      mergedPaths.length !== run.conflictedPaths.length ||
      JSON.stringify(stop) !== JSON.stringify(run.protectedStop ?? null);
    const next = changed
      ? this.save({ ...run, conflictedPaths: mergedPaths, protectedStop: stop })
      : run;
    return { run: next, stop };
  }

  /**
   * The push gate for a fixer session (`create_pull_request`), independent of its reports:
   * a closed/merged PR, a protected path in the actual conflict set (merge-tree enumeration
   * or still-unmerged index paths), or paths still unmerged refuse the push. A protected
   * detection ends the run here, before any push; protected paths that merged cleanly do not.
   */
  async pushRefusal(sessionId: string): Promise<MergeFixPushRefusal | null> {
    const run = this.runForSession(sessionId);
    if (!run) return null;
    // Terminal stops still refuse: a protected stop (or a closed PR) ended the run precisely
    // so this session's next push does not happen.
    if (run.protectedStop) {
      return {
        code: "merge_fix_protected",
        message: `Merge-fix stopped before pushing: protected path(s) conflicted (${run.protectedStop.paths.join(", ")}). Abort the merge, confirm the worktree is clean, and finish blocked naming these files.`,
      };
    }
    if (run.reason === "pr_closed") {
      return {
        code: "merge_fix_pr_closed",
        message: `Pull request #${run.prNumber} is closed: the merge-fix run has stopped, so this push is refused. Nothing was pushed for it.`,
      };
    }
    if (run.reason === "detection_failed") {
      return {
        code: "merge_fix_detection_failed",
        message: `Merge-fix stopped: CodeDen could not enumerate the actual merge conflicts, so it cannot prove no protected path conflicts. Nothing was pushed for it; retry once git can enumerate conflicts.`,
      };
    }
    if (!mergeFixIsActive(run) || run.state !== "fixing") return null;
    let pr: GithubPr | null = null;
    try {
      pr = await this.deps.github.getPrStatus(run.projectId, run.prNumber);
    } catch {
      pr = null;
    }
    if (pr?.state === "closed") {
      this.finish(run, {
        state: "aborted",
        reason: "pr_closed",
        reasonDetail: `Pull request #${run.prNumber} was closed while the fixer worked, so the run stopped with nothing pushed.`,
      });
      return {
        code: "merge_fix_pr_closed",
        message: `Pull request #${run.prNumber} is closed: the merge-fix run has stopped, so this push is refused. Nothing was pushed for it.`,
      };
    }
    if (pr?.state === "merged") {
      return {
        code: "merge_fix_pr_closed",
        message: `Pull request #${run.prNumber} already merged: this push is refused.`,
      };
    }
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return null;
    const { unmerged, conflicted, failure } = await this.worktreeInspection(run, session);
    if (failure) {
      this.detectionFailed(run, failure);
      return {
        code: "merge_fix_detection_failed",
        message: `Merge-fix stopped before pushing: CodeDen could not enumerate the actual merge conflicts (${failure}), so it cannot prove no protected path conflicts. Nothing was pushed; retry once git can enumerate conflicts (fetch origin/${run.baseBranch}).`,
      };
    }
    const recorded = this.recordDetected(run, unmerged, conflicted);
    if (recorded.stop) {
      const stopped = this.finish(recorded.run, {
        state: "still_conflicting",
        reason: "protected",
        reasonDetail: clip(
          `${recorded.stop.rules.join("; ")}: ${recorded.stop.paths.join(", ")} (detected in the worktree, not only reported).`,
        ),
        step: "resolving",
      });
      void stopped;
      return {
        code: "merge_fix_protected",
        message: `Merge-fix stopped before pushing: protected path(s) conflicted (${recorded.stop.paths.join(", ")}). Abort the merge, confirm the worktree is clean, and finish blocked naming these files.`,
      };
    }
    if (unmerged.length > 0) {
      this.save({ ...recorded.run, step: "resolving" });
      return {
        code: "merge_fix_unresolved",
        message: `Merge-fix push refused: these paths are still unmerged: ${unmerged.join(", ")}. Resolve them (or abort the merge cleanly) before pushing.`,
      };
    }
    return null;
  }

  private async commentForcePush(run: MergeFixRun): Promise<void> {
    try {
      await this.deps.github.commentOnIssue(
        run.projectId,
        run.prNumber,
        [
          `CodeDen merge-fix force-pushed \`${run.headBranch}\` (the fixer rebased onto \`${run.baseBranch}\` because merging was impossible).`,
          `Fixer session: ${run.sessionId ?? "(unknown)"}. The run is flagged \`forcePushed\` in CodeDen.`,
        ].join("\n"),
      );
    } catch (error) {
      this.deps.log?.(`merge-fix: force-push comment on #${run.prNumber}: ${errorMessage(error)}`);
    }
  }

  // ---------------------------------------------------------------- settlement

  /**
   * Settle a run after its fixer's turn reported a result (or the session ended): read the
   * PR as GitHub now sees it and either retry the owner's merge (clean + green), spend the
   * next bounded round, or end with the reason named. Idempotent per reported result.
   */
  async settle(runId: string): Promise<void> {
    this.ensureLoaded();
    const run = this.byId.get(runId);
    if (!run || !mergeFixIsActive(run)) return;
    let pr: GithubPr;
    try {
      pr = await this.deps.github.getPrStatus(run.projectId, run.prNumber);
    } catch (error) {
      this.deps.log?.(`merge-fix: settle #${run.prNumber}: ${errorMessage(error)}`);
      return;
    }
    const again = this.byId.get(runId);
    if (!again || !mergeFixIsActive(again)) return;
    // A queued run has no fixer turn to settle (its blocker clearing advances it) — except
    // terminal PR news, which ends it instead of starting a fixer for a gone PR.
    if (again.state === "queued" && pr.state !== "closed" && pr.state !== "merged") return;
    const session = again.sessionId ? this.deps.repo.find(again.sessionId)?.session : undefined;
    const resultAt = session?.result?.at ?? null;
    const fresh =
      resultAt !== null && (again.settledResultAt == null || resultAt > again.settledResultAt);
    const stale =
      resultAt !== null && again.settledResultAt != null && resultAt <= again.settledResultAt;
    // A stale result (the joined session's earlier work) spends nothing while the head is
    // still the one the run started from; new head/checks evidence settles on its own key.
    if (stale && pr.headSha === again.startHeadSha) return;
    // Mid-turn with nothing fresh reported: the turn's own finish settles this run.
    if (session && (session.status === "running" || session.status === "waiting") && !fresh) {
      return;
    }
    // Claim this exact observation once: the same reported result against the same PR state
    // settles one round only, while a later checks pass/fail (new PR state) settles again.
    const key = [
      runId,
      resultAt ?? session?.status ?? "none",
      pr.state,
      pr.headSha ?? "none",
      pr.mergeable,
      pr.checks.state,
    ].join(":");
    if (this.settled.has(key)) return;
    this.settled.add(key);
    const claimed =
      resultAt !== null && resultAt !== again.settledResultAt
        ? this.save({ ...again, settledResultAt: resultAt })
        : again;
    return this.settleWith(claimed, pr);
  }

  private async settleWith(runIn: MergeFixRun, pr: GithubPr): Promise<void> {
    let run = runIn;
    const session = run.sessionId ? this.deps.repo.find(run.sessionId)?.session : undefined;
    const result = session?.result;

    if (pr.state === "merged") {
      this.finish(run, { state: "merged", step: "done" });
      return;
    }
    if (pr.state === "closed") {
      const moved =
        run.startHeadSha && pr.headSha && pr.headSha !== run.startHeadSha
          ? ` (its head moved ${run.startHeadSha.slice(0, 7)} → ${pr.headSha.slice(0, 7)} before the close)`
          : "";
      this.finish(run, {
        state: "aborted",
        reason: "pr_closed",
        reasonDetail: `Pull request #${run.prNumber} was closed while the fixer worked, so the run stopped${moved}. No merge is retried for a closed pull request.`,
      });
      return;
    }
    if (run.protectedStop) {
      const moved =
        run.startHeadSha && pr.headSha && pr.headSha !== run.startHeadSha
          ? ` (the head moved ${run.startHeadSha.slice(0, 7)} → ${pr.headSha.slice(0, 7)} despite the stop)`
          : " (the branch is unchanged)";
      this.finish(run, {
        state: "still_conflicting",
        reason: "protected",
        reasonDetail: clip(
          `${run.protectedStop.rules.join("; ") || "Protected paths"}: ${run.protectedStop.paths.join(", ")}${moved}`,
        ),
        step: run.step === "done" ? run.step : "resolving",
      });
      return;
    }

    // Independent of the fixer's reports: the actual conflict set (merge-tree enumeration
    // plus still-unmerged paths). A protected detection stops the run here even when the
    // agent misreported its files; a protected path that merged cleanly does not stop it.
    let detectedUnmerged: string[] = [];
    if (session) {
      const inspection = await this.worktreeInspection(run, session);
      detectedUnmerged = inspection.unmerged;
      // Fail closed: without an enumeration CodeDen cannot prove no protected path
      // conflicts, so the run stops here — never a silently narrowed detection.
      if (inspection.failure) {
        this.detectionFailed(run, inspection.failure);
        return;
      }
      if (inspection.conflicted.length > 0 || inspection.unmerged.length > 0) {
        const recorded = this.recordDetected(run, inspection.unmerged, inspection.conflicted);
        run = recorded.run;
        if (recorded.stop) {
          const moved =
            run.startHeadSha && pr.headSha && pr.headSha !== run.startHeadSha
              ? ` (the head moved ${run.startHeadSha.slice(0, 7)} → ${pr.headSha.slice(0, 7)} despite the stop)`
              : " (the branch is unchanged)";
          this.finish(run, {
            state: "still_conflicting",
            reason: "protected",
            reasonDetail: clip(
              `${recorded.stop.rules.join("; ")}: ${recorded.stop.paths.join(", ")}${moved}`,
            ),
            step: "resolving",
          });
          return;
        }
      }
    }
    if (
      detectedUnmerged.length > 0 &&
      result?.outcome !== "blocked" &&
      result?.outcome !== "failed"
    ) {
      await this.nextRoundOrEnd(
        run,
        pr,
        `these paths are still unmerged: ${detectedUnmerged.join(", ")}`,
        "still_conflicting",
        failingCheckName(pr),
      );
      return;
    }

    const headUnchanged = !run.startHeadSha || !pr.headSha || pr.headSha === run.startHeadSha;
    // Blocked only by red checks the fixer already named: spend the next bounded round
    // rather than ending the run (a blocked finish for any other cause ends it below).
    if (result?.outcome === "blocked" && run.failingCheck) {
      await this.nextRoundOrEnd(
        run,
        pr,
        `the checks failed (\`${run.failingCheck}\`)`,
        "checks_red",
        run.failingCheck,
      );
      return;
    }

    const ended =
      session && TERMINAL_SESSION_STATUSES.has(session.status) && !result
        ? ("failed" as const)
        : null;
    if (ended || result?.outcome === "blocked" || result?.outcome === "failed") {
      const clean = await this.worktreeClean(session);
      this.finish(run, {
        state: "aborted",
        reason: result ? "aborted" : "fixer_failed",
        reasonDetail: clip(
          `${result?.summary ?? session?.status ?? "The fixer session ended without a result."}${clean}${
            detectedUnmerged.length > 0 ? ` Still unmerged: ${detectedUnmerged.join(", ")}.` : ""
          }`,
        ),
        failingCheck: run.failingCheck ?? failingCheckName(pr),
      });
      return;
    }

    if (pr.mergeable === "conflicting") {
      const failing = run.failingCheck ?? failingCheckName(pr);
      const why = headUnchanged
        ? failing
          ? `the checks failed (\`${failing}\`) and nothing was pushed`
          : "nothing was pushed and the pull request still conflicts"
        : "the pull request still conflicts after the push";
      await this.nextRoundOrEnd(
        run,
        pr,
        why,
        failing ? "checks_red" : "still_conflicting",
        failing,
      );
      return;
    }

    if (pr.checks.state === "failure") {
      const failing = run.failingCheck ?? failingCheckName(pr) ?? pr.checks.checks[0]?.name ?? null;
      await this.nextRoundOrEnd(
        run,
        pr,
        `check \`${failing ?? "unknown"}\` failed on the new head`,
        "checks_red",
        failing,
      );
      return;
    }
    if (pr.checks.state === "pending" || pr.mergeable === "unknown") {
      // GitHub has not finished working out the merge/checks: wait for the next PR event
      // (pr.updated / checks_passed) instead of guessing a refusal.
      this.save({ ...run, step: "retrying_merge", reason: null, reasonDetail: null });
      return;
    }
    await this.attemptMerge(run, pr);
  }

  /** Spend the next bounded round (a follow-up to the same session), or end naming why. */
  private async nextRoundOrEnd(
    run: MergeFixRun,
    pr: GithubPr,
    why: string,
    reason: "checks_red" | "still_conflicting",
    failingCheck: string | null,
  ): Promise<void> {
    const session = run.sessionId ? this.deps.repo.find(run.sessionId)?.session : undefined;
    const canRound =
      run.attempts < run.maxRounds &&
      this.deps.sessions !== undefined &&
      session !== undefined &&
      session.status !== "failed" &&
      session.status !== "stopped";
    if (!canRound) {
      this.finish(run, {
        state: "still_conflicting",
        reason,
        failingCheck,
        reasonDetail: clip(
          `Still conflicting after ${run.attempts} of ${run.maxRounds} rounds: ${why}. Fixer session ${run.sessionId ?? "(none)"}.`,
        ),
      });
      return;
    }
    const next: MergeFixRun = {
      ...run,
      attempts: run.attempts + 1,
      step: "resolving",
      failingCheck,
      reason: null,
      reasonDetail: null,
    };
    this.save(next);
    try {
      await this.deps.sessions?.send(next.sessionId as string, followUpPrompt(next, why));
    } catch (error) {
      this.finish(next, {
        state: "aborted",
        reason: "fixer_failed",
        reasonDetail: clip(`The next fixer round could not be sent: ${errorMessage(error)}`),
      });
      return;
    }
    void pr;
  }

  /** Retry the owner's merge through the normal rail — only called clean + green. */
  private async attemptMerge(run: MergeFixRun, pr: GithubPr): Promise<void> {
    if (pr.state === "closed") {
      this.finish(run, {
        state: "aborted",
        reason: "pr_closed",
        reasonDetail: `Pull request #${run.prNumber} was closed, so no merge is retried for it.`,
      });
      return;
    }
    if (pr.mergeable === "unknown") {
      this.save({ ...run, step: "retrying_merge", reason: null, reasonDetail: null });
      return;
    }
    const retrying = this.save({ ...run, step: "retrying_merge" });
    let merged: boolean;
    try {
      const res = await this.deps.github.mergePr(githubPrId(run.projectId, run.prNumber), {
        method: run.mergeMethod,
        ...(pr.headSha ? { sha: pr.headSha } : {}),
        ...(run.commitTitle ? { commitTitle: run.commitTitle } : {}),
        ...(run.commitMessage ? { commitMessage: run.commitMessage } : {}),
      });
      merged = res.merged;
    } catch (error) {
      this.finish(retrying, {
        state: "still_conflicting",
        reason: "merge_refused",
        reasonDetail: clip(`GitHub refused the retried merge: ${errorMessage(error)}`),
      });
      return;
    }
    if (merged) {
      this.finish(retrying, { state: "merged", step: "done" });
      return;
    }
    this.finish(retrying, {
      state: "still_conflicting",
      reason: "merge_refused",
      reasonDetail:
        "GitHub did not merge the pull request when retried (a required check or review may still be missing).",
    });
  }

  /** Retry queued runs whose blocker cleared (their recorded merge intent is honoured). */
  async advanceQueued(projectId?: string): Promise<void> {
    this.ensureLoaded();
    for (const run of [...this.byPr.values()]) {
      if (run.state !== "queued") continue;
      if (projectId && run.projectId !== projectId) continue;
      const key = `${run.id}:${run.startedAt}`;
      if (this.advancing.has(key)) continue;
      this.advancing.add(key);
      try {
        let pr: GithubPr;
        try {
          pr = await this.deps.github.getPrStatus(run.projectId, run.prNumber);
        } catch {
          continue;
        }
        if (pr.state === "merged") {
          this.finish(run, { state: "merged", step: "done" });
          continue;
        }
        if (pr.state === "closed") {
          this.finish(run, {
            state: "aborted",
            reason: "pr_closed",
            reasonDetail: `Pull request #${run.prNumber} was closed while this run queued, so it stopped without starting a fixer.`,
          });
          continue;
        }
        if (pr.mergeable !== "conflicting") {
          if (pr.checks.state === "failure") {
            this.finish(run, {
              state: "still_conflicting",
              reason: "checks_red",
              failingCheck: failingCheckName(pr),
              reasonDetail: clip(
                `Checks failed while queued: \`${failingCheckName(pr) ?? "unknown"}\`.`,
              ),
            });
          } else if (pr.checks.state === "pending" || pr.mergeable === "unknown") {
            this.save({ ...run, state: "fixing", step: "retrying_merge", reason: null });
          } else {
            await this.attemptMerge({ ...run, state: "fixing" }, pr);
          }
          continue;
        }
        const blocked = this.blockerFor(pr);
        if (blocked.queued || blocked.join) continue;
        const fixing: MergeFixRun = {
          ...run,
          state: "fixing",
          step: "fetching",
          reason: null,
          reasonDetail: null,
          sessionId: null,
        };
        this.save(fixing);
        await this.launch(fixing, pr);
      } finally {
        this.advancing.delete(key);
      }
    }
  }

  // ---------------------------------------------------------------- internals

  private finish(
    run: MergeFixRun,
    patch: Partial<
      Pick<MergeFixRun, "state" | "step" | "reason" | "reasonDetail" | "failingCheck">
    >,
  ): MergeFixRun {
    return this.save({
      ...run,
      ...patch,
      endedAt: this.nowIso(),
      step: patch.step ?? run.step,
    });
  }

  private save(run: MergeFixRun): MergeFixRun {
    const stored: MergeFixRun = MergeFixRunSchema.parse({ ...run, updatedAt: this.nowIso() });
    this.byId.set(stored.id, stored);
    const current = this.byPr.get(prKey(stored.projectId, stored.prNumber));
    if (!current || current.id === stored.id || stored.startedAt >= current.startedAt) {
      this.byPr.set(prKey(stored.projectId, stored.prNumber), stored);
    }
    // A run's session changes once (queued behind a blocker is not its fixer): drop stale links.
    for (const [sid, rid] of this.bySession) if (rid === stored.id) this.bySession.delete(sid);
    if (stored.sessionId) this.bySession.set(stored.sessionId, stored.id);
    this.deps.store.append([
      { type: "merge_fix.updated", sessionId: stored.sessionId, payload: { mergeFix: stored } },
    ]);
    return stored;
  }

  private onEvents(batch: RawEventEnvelope[]): void {
    this.ensureLoaded();
    for (const e of batch) {
      if (e.type === "session.updated") {
        const session = (e.payload as { session?: Session }).session;
        if (!session) continue;
        const runId = this.bySession.get(session.id);
        const known = runId ? this.byId.get(runId) : undefined;
        if (known?.state === "queued") {
          if (TERMINAL_SESSION_STATUSES.has(session.status)) {
            setImmediate(
              () => void this.advanceQueued(session.projectId ?? undefined).catch(() => undefined),
            );
          }
        } else if (runId) {
          if (session.result || TERMINAL_SESSION_STATUSES.has(session.status)) {
            setImmediate(
              () =>
                void this.settle(runId).catch((err: unknown) =>
                  this.deps.log?.(`merge-fix: settle: ${errorMessage(err)}`),
                ),
            );
          }
        } else if (TERMINAL_SESSION_STATUSES.has(session.status) && session.projectId) {
          setImmediate(
            () => void this.advanceQueued(session.projectId ?? undefined).catch(() => undefined),
          );
        }
        continue;
      }
      if (
        e.type === "pr.checks_passed" ||
        e.type === "pr.checks_failed" ||
        e.type === "pr.closed" ||
        e.type === "pr.updated" ||
        e.type === "pr.merged"
      ) {
        const pr = (e.payload as { pr?: GithubPr }).pr;
        if (!pr) continue;
        const run = this.byPr.get(prKey(pr.projectId, pr.number));
        // Any live run settles on PR news — not only at retrying_merge: a fixer that pushed
        // and went idle hears about red CI only through pr.checks_failed, and a PR closed
        // under it only through pr.closed. Settle's claim key + fresh-result guard keep
        // incidental pr.updated events from spending rounds.
        if (run && mergeFixIsActive(run)) {
          const runId = run.id;
          setImmediate(() => void this.settle(runId).catch(() => undefined));
        }
      }
    }
  }

  /** Who already owns this PR's work/branch: join its session, or queue behind it — never race. */
  private blockerFor(pr: GithubPr): {
    join?: Session;
    queued?: { sessionId: string | null; detail: string };
  } {
    const active = this.deps.repo
      .list({ projectId: pr.projectId, status: [...ACTIVE_SESSION_STATUSES] })
      .filter((s) => !s.archivedAt);
    const sameKey = active.find((s) => s.workKey === `pr:${pr.number}`);
    if (sameKey) return { join: sameKey };
    const branchUser = active.find(
      (s) => s.branch === pr.headBranch && s.worktreePath && !s.worktreeRemovedAt,
    );
    if (branchUser) {
      return {
        queued: {
          sessionId: branchUser.id,
          detail: `Branch ${pr.headBranch} is in use by session ${branchUser.id} (${branchUser.purpose}). The fixer queues behind it instead of racing its worktree.`,
        },
      };
    }
    // The PR's own session still holds the branch in its worktree (the common case: the author
    // finished and went idle). A second worktree on that branch cannot be made, so the fixer
    // joins that session — it has the context and owns the branch — unless it never ran a turn
    // (a start its provider refused never got a brief worth answering; then queue behind it).
    const authorId = pr.sessionId;
    const author = authorId ? this.deps.repo.find(authorId)?.session : undefined;
    if (
      author &&
      author.branch === pr.headBranch &&
      author.worktreePath &&
      !author.worktreeRemovedAt
    ) {
      const neverRan = author.status === "failed" && this.deps.repo.turnCount(author.id) === 0;
      if (!neverRan) return { join: author };
      return {
        queued: {
          sessionId: author.id,
          detail: `Branch ${pr.headBranch} is held by session ${author.id}, which never started a turn. The fixer queues behind it instead of racing its worktree.`,
        },
      };
    }
    const run = this.deps.repo
      .activeWork(pr.projectId)
      .find((w) => w.workKey === `pr:${pr.number}` && w.kind === "automation_run");
    if (run) {
      return {
        queued: {
          sessionId: run.sessionId,
          detail: `${run.workKey} is already running for this pull request. The fixer queues behind it.`,
        },
      };
    }
    return {};
  }

  /** The frozen checks, read as session creation reads them: from the project's own folder. */
  private checkCommands(projectId: string): string[] {
    try {
      const project: Project = this.deps.projects.get(projectId);
      // Every frozen check by its label: a shell command as written, a Minecraft smoke
      // check by its launch line (it has no `command` to run verbatim).
      return checksOf(readProjectConfig(project.path)).map((c) => checkLabel(c));
    } catch {
      return [];
    }
  }

  /** Whether the fixer's worktree is clean right now (its abort duty, checked not assumed). */
  private async worktreeClean(session: Session | undefined): Promise<string> {
    if (!session) return "";
    try {
      const result = await runnerForSession(this.deps, session.id).request(
        { name: "git.status", cwd: sessionWorkdir(session) },
        30_000,
      );
      if (result.files.length === 0) return " Its worktree is clean.";
      const names = result.files
        .slice(0, 3)
        .map((f) => f.path)
        .join(", ");
      return ` Its worktree still has ${result.files.length} uncommitted file(s): ${names}.`;
    } catch {
      return "";
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const rows = this.deps.db
        .select({ seq: events.seq, payload: events.payload })
        .from(events)
        .where(eq(events.type, "merge_fix.updated"))
        .orderBy(desc(events.seq))
        .limit(SCAN_LIMIT)
        .all();
      for (const row of rows) {
        const parsed = MergeFixRunSchema.safeParse(
          (row.payload as { mergeFix?: unknown } | null)?.mergeFix,
        );
        if (!parsed.success) continue;
        const run = parsed.data;
        if (!this.byId.has(run.id)) this.byId.set(run.id, run);
      }
      // Rows are newest-first and byId holds each run's latest snapshot in that order, so the
      // first run seen per PR / per session is the current one. A session reused by a Retry
      // must map to the new run, never be shadowed by the older run that also used it.
      for (const run of this.byId.values()) {
        const key = prKey(run.projectId, run.prNumber);
        if (!this.byPr.has(key)) this.byPr.set(key, run);
        if (run.sessionId && !this.bySession.has(run.sessionId)) {
          this.bySession.set(run.sessionId, run.id);
        }
      }
    } catch (error) {
      this.deps.log?.(`merge-fix: reload runs: ${errorMessage(error)}`);
    }
  }

  private nowIso(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }
}

function prKey(projectId: string, number: number): string {
  return `${projectId}:${number}`;
}

export { MERGE_FIX_STEP_LABELS };
