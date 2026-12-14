import type { WorkspaceStarting, WorkspaceStartStep } from "@codeden/contracts";

const STEP: Record<WorkspaceStartStep, string> = {
  waiting: "Waiting for a free start slot",
  workspace: "Making the workspace",
  setup: "Running setup",
  opening: "Opening the agent",
};

/** What the start is doing, with its detail (the setup command, what it waits behind). */
export function startStepText(starting: WorkspaceStarting): string {
  const base = STEP[starting.step];
  const doing = starting.detail ? `${base}: ${starting.detail}` : `${base}…`;
  return starting.stalled
    ? `No progress for 10 minutes (${doing}). Retry it from the inbox.`
    : doing;
}
