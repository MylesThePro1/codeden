import { basename } from "node:path";
import { doneGateEligible, type Session } from "@codeden/contracts";
import { readProjectConfig } from "../projects/project-config";
import { pathsOverlap } from "./conflicts";

/**
 * Whether the done gate applies to `session` in the project at `projectPath` (#576):
 * `doneGateEligible` with the project's `.codeden/project.json` read from the project's own
 * folder, never the session's worktree, so an agent can't turn the gate off in its branch.
 * The single eligibility entry point for the finish gate (#577) and the PR-opened trigger
 * (#578). No project path: never gated.
 */
export function doneGateApplies(session: Session, projectPath: string | null | undefined): boolean {
  if (!projectPath) return false;
  return doneGateEligible(session, readProjectConfig(projectPath));
}

/** Whether a changed path touches a path the issue named: the same path, inside a named folder, or a bare file name. */
export function touchesNamedPath(changed: string, named: string): boolean {
  if (pathsOverlap(changed, named)) return true;
  return !named.includes("/") && basename(changed) === named;
}

/** Everything the gate checks a session's done claim against (#577). */
export interface DoneGateEvidence {
  /** The session's pull request; null when it has none. */
  pr: { state: string } | null;
  /** Paths the session's branch changes against its base branch. */
  changedPaths: readonly string[];
  /** Paths the linked issue names; empty when it names none. */
  issuePaths: readonly string[];
  /** Test evidence: what the agent reported running, or the project checks' green run. */
  tests: string | null;
}

/**
 * What the evidence is missing, in the order the gate reports it; empty when the done claim
 * stands (#577): an open pull request, a diff that is not empty, a diff touching a path the
 * issue names when it names any, and test evidence.
 */
export function missingDoneGateEvidence(evidence: DoneGateEvidence): string[] {
  const missing: string[] = [];
  if (evidence.pr?.state !== "open") missing.push("no pull request is open yet");
  if (evidence.changedPaths.length === 0) missing.push("no changes");
  else if (
    evidence.issuePaths.length > 0 &&
    !evidence.changedPaths.some((changed) =>
      evidence.issuePaths.some((named) => touchesNamedPath(changed, named)),
    )
  ) {
    missing.push(
      `the diff touches none of the paths the issue names: ${evidence.issuePaths.join(", ")}`,
    );
  }
  if (!evidence.tests?.trim()) {
    missing.push(
      "no test evidence: run the tests and call finish with `tests`, or let the project checks pass",
    );
  }
  return missing;
}
