import type { StartStep } from "@codeden/contracts";

/**
 * What a starting session is doing, in one line: its real step (waiting for a slot, making
 * the workspace, running setup, opening the agent), not a generic "Starting". Null without one.
 */
export function startStepNote(step: StartStep | null | undefined): string | null {
  if (!step) return null;
  switch (step.step) {
    case "slot":
      return "Waiting for a free agent slot…";
    case "workspace":
      return step.detail ? `Making the workspace (${step.detail})…` : "Making the workspace…";
    case "setup":
      return step.detail ? `Running setup: ${step.detail}…` : "Running setup…";
    case "agent":
      return step.detail ? `Opening the ${step.detail} agent…` : "Opening the agent…";
  }
}
