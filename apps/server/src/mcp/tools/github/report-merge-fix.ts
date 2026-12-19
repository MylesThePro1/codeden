import { MergeFixReport } from "@codeden/contracts";
import { defineTool, ToolError } from "../../define";

/**
 * `report_merge_fix` (#130): a merge-fixer session's own progress report — its real step, the
 * files that conflicted, the failing check, and (before pushing) a rebase's force-push. Only
 * listed for the session that is fixing a PR's conflicts; the server applies the protected
 * stop-list to the reported paths itself.
 */
export const reportMergeFixTool = defineTool({
  name: "report_merge_fix",
  description:
    "Report your merge-fix progress: your current step (merging, resolving, running_checks, pushing), every conflicted path you saw, the failing check when checks are red, and `forcePushed: true` BEFORE you force-push a rebased branch (a force-push is always disclosed). If a conflicted path is protected (migrations, docs/DESIGN.md, packages/contracts/src/**), report the paths, abort the merge, and finish blocked — CodeDen refuses your push. Only for fixer sessions.",
  roles: ["agent"],
  scope: "session",
  alwaysLoad: true,
  isAvailable: (services, caller) =>
    caller?.sessionId != null && services.github.mergeFix.runForSession(caller.sessionId) != null,
  input: MergeFixReport,
  handler: async (input, { services, sessionId }) => {
    if (!sessionId) throw new ToolError("report_merge_fix needs a session");
    const run = await services.github.reportMergeFix(sessionId, input);
    if (!run) throw new ToolError("This session is not fixing a pull request's conflicts.");
    if (run.protectedStop) {
      return `Protected paths conflicted (${run.protectedStop.paths.join(", ")}): the run has stopped. Abort the merge (\`git merge --abort\`), confirm \`git status\` is clean, push nothing, and call \`finish\` with outcome \`blocked\` naming these files.`;
    }
    return `Recorded: #${run.prNumber} is ${run.state} at step ${run.step} (round ${run.attempts} of ${run.maxRounds}).`;
  },
});
