import {
  type FactoryLimits,
  type FactoryTuning,
  type MergeCheck,
  type MergeCheckName,
  type MergeCheckState,
  type ProtectedAreas,
  REVIEW_OFF_DETAIL,
  type ReviewVerdict,
  type WorkType,
} from "@codeden/contracts";
import type { FactoryPr, OwnerCommentRead } from "./github-port";
import {
  changedPaths,
  isDocFile,
  isNonCodeFile,
  isTestFile,
  isUiFile,
  protectedHits,
} from "./policy";
import type { ProjectChecksGate } from "./project-checks";
import { type RecheckCause, recheckWhy } from "./recheck";
import { changeSize, overSizeLimit, sizeLimitText } from "./size";
import { referencedScreenshots } from "./ui-evidence";

/** Everything the merge checks look at for one pull request. */
export interface CheckInputs {
  pr: FactoryPr;
  issueTitle: string | null;
  review: ReviewVerdict | null;
  /**
   * The head commit the review covers (`approval.ts`): an approval passes only while it is the
   * PR's head. Null when unknown.
   */
  approvedHead: string | null;
  /**
   * The PR's head moved after the reviewer approved: an agent resolved merge conflicts, or new
   * commits came. The approval waits for the reviewer's re-check of what changed; null when no
   * re-check is owed.
   */
  recheck?: RecheckCause | null;
  /** Provider of the reviewer, for the pending message. */
  reviewer: string | null;
  /** The item's pipeline; a docs change that touches no code needs no agent review. */
  type: WorkType | null;
  /**
   * Reviews were off in the settings when the item reached review (`FactoryItem.agentReview`):
   * the `review` check is skipped (`REVIEW_OFF_DETAIL`), and the tests and security checks judge
   * without a reviewer. Absent or false: reviewed as usual.
   */
  reviewOff?: boolean;
  /** Screenshots attached; null when not looked up (no UI files). */
  evidence: boolean | null;
  /** Test output attached with `attach_evidence`; null when not looked up. */
  testOutput: boolean | null;
  /** Result of the configured audit command; null while not run (or not configured). */
  audit: { ok: boolean; detail: string } | null;
  auditConfigured: boolean;
  /**
   * The project's own checks in the merge gate (`project-checks.ts`): the frozen commands and
   * their run's result. Absent or `off` when the setting is off.
   */
  projectChecks?: ProjectChecksGate | null;
  /**
   * True once CI had its time to start on this head commit (measured from when the factory
   * first saw the head); before that "no checks" counts as not reported yet.
   */
  ciTimedOut: boolean;
  /**
   * The newest owner comment and the head commit's date. Null when GitHub couldn't be read
   * (the check waits); absent when it wasn't looked up.
   */
  ownerComment?: OwnerCommentRead | null;
  /** Only set after checking the target branch rules and active workflows. */
  ciAbsent?: boolean;
  ciWait?: string;
  /**
   * The PR's red CI fails only checks that fail on the default branch too (`inherited-ci.ts`):
   * the `ci` check waits with this detail instead of failing. Absent or null: judged as usual.
   */
  ciInherited?: string | null;
  limits: FactoryLimits;
  tuning: FactoryTuning;
  /** Why the PM let this item go over the size limit; null when it didn't. */
  largeChange: string | null;
  /**
   * An automatic revert of a factory merge (`revert.ts`): its own CI run is its test evidence,
   * it needs no screenshots (it restores what was reviewed with them) and its size isn't counted.
   */
  revert?: boolean;
  areas: ProtectedAreas;
  now: string;
}

/** Overall result: merge, wait, fix (or fail), or hand to a human. */
export type ChecksOutcome = "pass" | "pending" | "fail" | "escalate";

const ORDER: MergeCheckName[] = [
  "protected_paths",
  "size",
  "ci",
  "review",
  "owner_comment",
  "tests",
  "test_results",
  "security",
  "ui_evidence",
];

/** A `## Test results` section in the PR description. */
const TEST_RESULTS_HEADING = /^#{1,6}\s*test results\b/im;

/** Whether the PR description reports test results. */
export function hasTestResults(body: string): boolean {
  return TEST_RESULTS_HEADING.test(body);
}

/** The `ci` check's detail while the PR has merge conflicts (the author is asked to rebase). */
export const CONFLICTS_DETAIL =
  "Merge conflicts with the base branch: no CI runs until they are resolved, so the author is rebasing";

/** The `review` check's detail while the reviewer re-checks a conflict resolution. */
export const RECHECK_DETAIL =
  "Rebased to resolve merge conflicts after the approval: the reviewer re-checks the resolution (git range-diff)";

/** The `review` check's detail while the approval covers an older head than the PR's. */
export function newCommitsDetail(approved: string | null, head: string | null): string {
  return `${recheckWhy("commits", approved, head)}: the approval covers only the head it reviewed, so the reviewer re-reviews what changed (git range-diff)`;
}

const NEVER_STARTED = "CI never started on ";

/** Why the `ci` check failed when no CI ever reported on the head commit. */
export function ciNeverStarted(headSha: string | null): string {
  const head = headSha ? headSha.slice(0, 7) : "the head commit";
  return `${NEVER_STARTED}${head}.`;
}

/** A failed check the author can't fix in code: CI that never started. */
export function notAuthorFixable(check: MergeCheck): boolean {
  return check.name === "ci" && (check.detail ?? "").startsWith(NEVER_STARTED);
}

/**
 * Code files of a change (not tests, docs, config or assets), for the tests checks only: a
 * change without code needs no tests or test results. Whether it is reviewed is `docsOnly`.
 */
export function codeFiles(files: readonly string[]): string[] {
  return files.filter((f) => !isTestFile(f) && !isNonCodeFile(f));
}

/**
 * Whether a PR is documentation only, so the docs pipeline may merge it without the
 * independent review: GitHub listed every file, and each one, old paths of renames included,
 * is documentation (`isDocFile`). A manifest, lock file, workflow, test or deleted file of any
 * other kind means it is reviewed like any other PR.
 */
export function docsOnly(pr: Pick<FactoryPr, "files" | "renamedFrom" | "changedFiles">): boolean {
  const all = changedPaths(pr);
  if (all.length === 0 || (pr.changedFiles ?? 0) > pr.files.length) return false;
  return all.every(isDocFile);
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** A comment's first line, short, for a check's detail. */
function firstLine(body: string): string {
  const line = body.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

function list(items: string[], max = 5): string {
  return items.length > max
    ? `${items.slice(0, max).join(", ")} and ${items.length - max} more`
    : items.join(", ");
}

/**
 * Evaluate the merge checks (§10.1 step 4). Pure: the caller gathers the inputs (PR details,
 * the reviewer's verdict, evidence, audit) and records the result on the item.
 */
export function evaluateChecks(i: CheckInputs): { checks: MergeCheck[]; outcome: ChecksOutcome } {
  const out = new Map<MergeCheckName, MergeCheck>();
  const set = (
    name: MergeCheckName,
    state: MergeCheckState,
    detail: string | null,
    escalate = false,
  ) => out.set(name, { name, state, detail, escalate, at: i.now });
  const files = i.pr.files;

  // A rename or copy counts under its old path too: moving a file out of a protected folder
  // removes it there.
  const hits = protectedHits({
    files: [...new Set([...files, ...(i.pr.renamedFrom ?? [])])],
    text: [i.pr.title, i.pr.body, i.issueTitle ?? ""].join("\n"),
    limits: i.limits,
    areas: i.areas,
  });
  if (hits.paths.length > 0 || hits.topics.length > 0) {
    const parts = [
      hits.paths.length ? `paths: ${list(hits.paths.map((h) => h.path))}` : "",
      hits.topics.length ? `topics: ${hits.topics.join(", ")}` : "",
    ].filter(Boolean);
    // Files that are always protected say why: CodeDen's own run on the user's machine or steer
    // the factory, and license files set the project's license terms.
    const always = hits.paths.flatMap((h) => (h.why ? [`${h.path} (${h.why})`] : []));
    const why = always.length ? `. These always need a person: ${list(always, 3)}` : "";
    set("protected_paths", "fail", `Touches protected areas (${parts.join("; ")})${why}`, true);
  } else set("protected_paths", "pass", null);

  const size = changeSize(i.pr);
  const measured = `${size.lines.toLocaleString("en")} lines in ${size.files} files${size.uncounted ? ` (${size.uncounted} lockfiles or generated files not counted)` : ""}`;
  if (i.revert) set("size", "skipped", `A revert: not counted (${measured})`);
  else if (!overSizeLimit(size, i.tuning)) set("size", "pass", measured);
  else if (i.largeChange) set("size", "pass", `${measured}; allowed by the PM: ${i.largeChange}`);
  else set("size", "fail", `${measured}, over the limit of ${sizeLimitText(i.tuning)}`);

  // A PR with merge conflicts can't merge and gets no new CI: it waits for the author's rebase
  // (red CI on it still fails, so the revise round fixes both).
  if (i.pr.mergeable === "conflicting" && i.pr.checks !== "failure")
    set("ci", "pending", CONFLICTS_DETAIL);
  else
    switch (i.pr.checks) {
      case "success":
        set("ci", "pass", null);
        break;
      case "failure":
        if (i.ciInherited) set("ci", "pending", i.ciInherited);
        else set("ci", "fail", `CI failed: ${list(i.pr.failedChecks) || "see the PR"}`);
        break;
      case "pending":
        set("ci", "pending", "CI is running");
        break;
      case "none":
        // Absent CI is only a skip when CI isn't required: with Require CI on, the watch
        // waits and then stops for the person, and this can never authorize a merge.
        if (i.ciAbsent && !i.revert && !i.tuning.requireCi)
          set("ci", "skipped", "No CI configured for this pull request");
        else if (i.ciWait) set("ci", "pending", i.ciWait);
        else if (!i.tuning.requireCi && !i.revert) set("ci", "skipped", "No checks reported");
        else if (!i.ciTimedOut)
          set("ci", "pending", "Checking whether CI applies to this pull request");
        else set("ci", "fail", ciNeverStarted(i.pr.headSha));
        break;
    }

  // Code and UI count under a rename's old path too: moving code into docs/ removes the code.
  const paths = changedPaths(i.pr);
  const code = codeFiles(paths);
  // The docs pipeline has no agent review (Implement docs change -> Merge), as long as the
  // change really is documentation only; config, manifests, lock files, workflows, tests and
  // code are reviewed like any other change.
  const docs = i.type === "docs" && docsOnly(i.pr);
  const reviewed = !docs && !i.reviewOff;
  if (i.reviewOff)
    set(
      "review",
      "skipped",
      `${REVIEW_OFF_DETAIL}: no agent review, CI and the other checks decide`,
    );
  else if (docs)
    set("review", "skipped", "Docs-only change: the docs pipeline has no agent review");
  else if (!i.review)
    set("review", "pending", `Waiting for the review${i.reviewer ? ` (${i.reviewer})` : ""}`);
  else if (i.review.verdict === "approve" && i.recheck === "conflicts")
    set("review", "pending", RECHECK_DETAIL);
  // An approval covers one head: commits since then wait for the reviewer.
  else if (
    i.review.verdict === "approve" &&
    (i.recheck || !i.pr.headSha || i.approvedHead !== i.pr.headSha)
  )
    set("review", "pending", newCommitsDetail(i.approvedHead, i.pr.headSha));
  else if (i.review.verdict === "approve") set("review", "pass", i.review.summary);
  else set("review", "fail", `${i.review.verdict}: ${i.review.summary}`);

  // A repository owner's newest word on the issue or PR outranks the code: when it came after
  // the head commit, a person is still talking and the merge waits for them.
  if (i.ownerComment === undefined) set("owner_comment", "skipped", "Not checked");
  else if (i.ownerComment === null)
    set("owner_comment", "pending", "Checking the newest owner comment");
  else {
    const c = i.ownerComment.comment;
    const headAt = i.ownerComment.headAt;
    const day = (at: string) => at.slice(0, 10);
    if (!c) set("owner_comment", "pass", "No owner comment");
    else if (!headAt)
      set(
        "owner_comment",
        "pending",
        `Checking whether the owner comment by @${c.author} is newer than the head commit`,
      );
    else if (Date.parse(c.at) > Date.parse(headAt))
      set(
        "owner_comment",
        "fail",
        `The newest owner comment is newer than the head commit: @${c.author} wrote on ${day(c.at)} (head ${day(headAt)}, ${c.at}) "${firstLine(c.body)}" ${c.url}`,
        true,
      );
    else
      set(
        "owner_comment",
        "pass",
        `The newest owner comment (@${c.author}, ${day(c.at)}) is older than the head commit`,
      );
  }

  const tests = files.filter(isTestFile);
  if (code.length === 0) set("tests", "pass", "No code changed");
  // No reviewer to judge that a change needs no tests: code comes with test changes.
  else if (i.reviewOff)
    set(
      "tests",
      tests.length ? "pass" : "fail",
      tests.length
        ? `${tests.length} test files changed`
        : `Code changed but no test files were added or updated (${REVIEW_OFF_DETAIL.toLowerCase()}, so no reviewer can judge that none are needed)`,
    );
  else if (!i.review)
    set(
      "tests",
      "pending",
      tests.length
        ? `${tests.length} test files changed`
        : "No test files changed; waiting for the reviewer",
    );
  else if (!i.review.tests.adequate)
    set(
      "tests",
      "fail",
      `Reviewer: tests are not adequate${i.review.tests.note ? ` (${i.review.tests.note})` : ""}`,
    );
  else if (tests.length === 0 && !i.review.tests.notNeeded)
    set("tests", "fail", "Code changed but no test files were added or updated");
  else
    set(
      "tests",
      "pass",
      tests.length ? `${tests.length} test files changed` : "Reviewer: no tests needed",
    );

  // The project's own checks (`.codeden/project.json`), when the gate uses them: a failure
  // names the command, a run in progress waits, and an opted-in project with none configured
  // says so instead of passing silently.
  const projectChecks = i.projectChecks;
  if (projectChecks && projectChecks.mode !== "off") {
    const current = out.get("tests");
    if (projectChecks.commands.length === 0) {
      if (current?.state !== "fail")
        set("tests", "skipped", "Project checks are not configured in .codeden/project.json");
    } else if (!projectChecks.result) {
      if (current?.state !== "fail")
        set("tests", "pending", projectChecks.waiting ?? "Project checks are running");
    } else if (!projectChecks.result.ok) {
      set("tests", "fail", projectChecks.result.detail);
    } else if (current?.state === "pass") {
      set(
        "tests",
        "pass",
        [current.detail, `Project checks passed (${projectChecks.commands.length})`]
          .filter(Boolean)
          .join("; "),
      );
    }
  }

  const ci = out.get("ci")?.state;
  if (i.revert) {
    // The revert restores code CI passed before: its own CI run is the evidence.
    const evidence = "A revert: its own CI run is the test evidence";
    if (ci === "pass") set("test_results", "pass", evidence);
    else if (ci === "fail") set("test_results", "fail", `${evidence}, and it failed`);
    else if (ci === "skipped") set("test_results", "skipped", "A revert, and no CI is configured");
    else set("test_results", "pending", `${evidence}: waiting for it`);
  } else if (hasTestResults(i.pr.body))
    set("test_results", "pass", "Test results in the PR description");
  else if (i.testOutput === true) set("test_results", "pass", "Test output attached");
  else if (code.length === 0) set("test_results", "skipped", "No code changed");
  else if (i.testOutput === null) set("test_results", "pending", "Checking for test results");
  else
    set(
      "test_results",
      "fail",
      "No test results: add a `## Test results` section to the PR or attach the test output with attach_evidence",
    );

  const concerns = i.review?.security.concerns ?? [];
  if (i.auditConfigured && i.audit && !i.audit.ok)
    set("security", "fail", `Audit failed: ${i.audit.detail}`);
  else if (concerns.length > 0) set("security", "fail", `Reviewer: ${concerns.join("; ")}`);
  else if (!reviewed && !(i.auditConfigured && !i.audit)) {
    const why = i.reviewOff
      ? `${REVIEW_OFF_DETAIL}: no reviewer security pass`
      : "Docs-only change";
    set("security", "pass", i.auditConfigured ? `Audit clean; ${lowerFirst(why)}` : why);
  } else if ((i.auditConfigured && !i.audit) || !i.review)
    set(
      "security",
      "pending",
      i.auditConfigured && !i.audit
        ? "Audit not run yet"
        : "Waiting for the reviewer's security pass",
    );
  else
    set(
      "security",
      "pass",
      i.auditConfigured
        ? `Audit clean; ${i.audit?.detail ?? ""}`.trim()
        : "Reviewer found no security concerns",
    );

  const ui = paths.filter(isUiFile);
  if (ui.length === 0) set("ui_evidence", "skipped", "No UI files changed");
  else if (i.revert)
    set("ui_evidence", "skipped", "A revert: it restores UI that was reviewed with screenshots");
  else if (i.evidence === true) set("ui_evidence", "pass", "Screenshots attached");
  else {
    const committed = referencedScreenshots(i.pr.body, paths);
    if (committed.length > 0)
      set("ui_evidence", "pass", `Screenshot committed in PR: ${list(committed)}`);
    else if (i.evidence === null) set("ui_evidence", "pending", "Checking for screenshots");
    else
      set(
        "ui_evidence",
        "fail",
        `UI files changed (${list(ui)}) but no screenshots were attached with attach_evidence`,
      );
  }

  const checks = ORDER.flatMap((n) => {
    const c = out.get(n);
    return c ? [c] : [];
  });
  const outcome: ChecksOutcome = checks.some((c) => c.escalate)
    ? "escalate"
    : checks.some((c) => c.state === "fail")
      ? "fail"
      : checks.some((c) => c.state === "pending")
        ? "pending"
        : "pass";
  return { checks, outcome };
}

/** Checks that failed (for fix prompts and reasons). */
export function failedChecks(checks: MergeCheck[]): MergeCheck[] {
  return checks.filter((c) => c.state === "fail");
}

/** True when two check lists say the same (ignoring timestamps). */
export function sameChecks(a: MergeCheck[], b: MergeCheck[]): boolean {
  const strip = (l: MergeCheck[]) => JSON.stringify(l.map(({ at: _at, ...rest }) => rest));
  return strip(a) === strip(b);
}
