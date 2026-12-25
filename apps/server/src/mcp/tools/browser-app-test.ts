import { type AppTestRun, AppTestRunRequest } from "@codeden/contracts";
import { browserAgent } from "../browser-agent";
import { defineTool } from "../define";

/** One run as the agent reads it: the verdict, each step, and what to do with the screenshots. */
export function describeAppTestRun(run: AppTestRun): string {
  const lines = [
    `App test ${run.state.toUpperCase()}: ${run.steps.filter((s) => s.status === "passed").length} of ${run.steps.length} steps passed, ${run.consoleSummary.errors} console errors, ${run.networkFailures.length} network failures.`,
  ];
  if (run.error) lines.push(`Error: ${run.error}`);
  for (const step of run.steps) {
    const detail = step.detail ? ` - ${step.detail}` : "";
    lines.push(`${step.index + 1}. ${step.kind}: ${step.status}${detail} (${step.durationMs}ms)`);
  }
  if (run.screenshotRefs.length > 0) {
    lines.push(
      `Screenshots: ${run.screenshotRefs.join(", ")}. Attach them with attach_evidence (files: [{ artifactId }]).`,
    );
  }
  return lines.join("\n");
}

/**
 * `browser_run_app_test` (#96): run a recorded step list on the session's browser with
 * assertions, and keep one run record. The saved test lives in the project's
 * `.codeden/project.json` (`appTest`); the steps and URL can also be passed for a one-off run.
 */
export const browserRunAppTest = defineTool({
  name: "browser_run_app_test",
  description:
    "Run a recorded app test on your session's browser: an ordered list of steps (goto, click, fill, assertions, screenshots) with a pass/fail verdict per step. Without steps it runs the project's saved `appTest` from .codeden/project.json; without a url it opens the saved url or starts the project's dev server for the run. Its screenshots are saved as artifacts you can attach with attach_evidence. Use it to prove UI work; the project's own test suite is not replaced by it.",
  roles: ["agent"],
  scope: "session",
  input: AppTestRunRequest,
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const run = await services.appTest.run(sessionId, input, await browserAgent(ctx));
    return describeAppTestRun(run);
  },
});
