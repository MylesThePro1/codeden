import { randomUUID } from "node:crypto";
import {
  ACTIVE_SESSION_STATUSES,
  checksOf,
  type GithubPr,
  githubPrId,
  MERGE_FIX_MAX_ROUNDS,
  MERGE_FIX_PROTECTED_RULES,
  MERGE_FIX_STEP_LABELS,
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
  async requestFix(pr: GithubPr): Promise<MergeFixRun> {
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
      startHeadSha: pr.headSha,
      startedAt: now,
      updatedAt: now,
      endedAt: null,
    };
    this.save(run);

    const blocked = this.blockerFor(pr);
    if (blocked.join) {
      run.sessionId = blocked.join.id;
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
      run.sessionId = blocked.queued.sessionId;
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
          run.sessionId = existing?.sessionId ?? null;
          return this.save(run);
        }
        const joined = await sessions.start({
          ...baseReq,
          conflict: { resolution: "join", sessionId: existing.sessionId },
        });
        run.sessionId = joined.status === "joined" ? joined.sessionId : existing.sessionId;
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
    if (!run || run.forcePushed) return;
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
    // A queued run has no fixer turn to settle: its blocker clearing advances it instead.
    if (!run || !mergeFixIsActive(run) || run.state === "queued") return;
    let pr: GithubPr;
    try {
      pr = await this.deps.github.getPrStatus(run.projectId, run.prNumber);
    } catch (error) {
      this.deps.log?.(`merge-fix: settle #${run.prNumber}: ${errorMessage(error)}`);
      return;
    }
    const again = this.byId.get(runId);
    if (!again || !mergeFixIsActive(again)) return;
    // Claim this exact observation once: the same reported result against the same PR state
    // settles one round only, while a later checks pass (new PR state) settles again.
    const session = again.sessionId ? this.deps.repo.find(again.sessionId)?.session : undefined;
    const key = [
      runId,
      session?.result?.at ?? session?.status ?? "none",
      pr.headSha ?? "none",
      pr.mergeable,
      pr.checks.state,
    ].join(":");
    if (this.settled.has(key)) return;
    this.settled.add(key);
    return this.settleWith(again, pr);
  }

  private async settleWith(run: MergeFixRun, pr: GithubPr): Promise<void> {
    const session = run.sessionId ? this.deps.repo.find(run.sessionId)?.session : undefined;
    const result = session?.result;

    if (pr.state === "merged") {
      this.finish(run, { state: "merged", step: "done" });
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
          `${result?.summary ?? session?.status ?? "The fixer session ended without a result."}${clean}`,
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
    if (pr.checks.state === "pending") {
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
    const retrying = this.save({ ...run, step: "retrying_merge" });
    let merged: boolean;
    try {
      const res = await this.deps.github.mergePr(githubPrId(run.projectId, run.prNumber), {
        method: "squash",
        ...(pr.headSha ? { sha: pr.headSha } : {}),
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
          } else if (pr.checks.state === "pending") {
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
    this.byPr.set(prKey(stored.projectId, stored.prNumber), stored);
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
      if (e.type === "pr.checks_passed" || e.type === "pr.updated" || e.type === "pr.merged") {
        const pr = (e.payload as { pr?: GithubPr }).pr;
        if (!pr) continue;
        const run = this.byPr.get(prKey(pr.projectId, pr.number));
        if (run && mergeFixIsActive(run) && run.step === "retrying_merge") {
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
      return checksOf(readProjectConfig(project.path)).map((c) => c.command);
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
        .select({ payload: events.payload })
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
      // Latest run per PR wins (events are newest-first, runs by startedAt desc within them).
      for (const run of this.byId.values()) {
        const key = prKey(run.projectId, run.prNumber);
        const current = this.byPr.get(key);
        if (!current || run.startedAt >= current.startedAt) this.byPr.set(key, run);
        if (run.sessionId) this.bySession.set(run.sessionId, run.id);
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
