import { doneGateEligible, type Session } from "@codeden/contracts";
import { readProjectConfig } from "../projects/project-config";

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
