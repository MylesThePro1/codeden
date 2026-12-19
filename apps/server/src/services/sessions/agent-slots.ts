import type { WorkspaceState } from "@codeden/contracts";

/**
 * The machine-wide limit on agent sessions working at once (`limits.maxActiveSessions`,
 * #603). A session beyond it waits in the ordinary queue, and the release of a slot wakes
 * that queue. The orchestrator and project managers are exempt, so the layer that controls
 * the work is never locked out by it.
 */

/** The start of every wait-for-a-slot reason, so one is told apart from other waits. */
const SLOT_WAIT = "Waiting for a free agent slot";

/** Why a session waits for a free slot of the machine-wide limit. */
export function agentSlotReason(limit: number): string {
  return `${SLOT_WAIT}: ${limit} agent session${limit === 1 ? " is" : "s are"} already working. It starts automatically when one is free.`;
}

/**
 * Whether a session's wait is for that limit, rather than for a draining runner, a sign-in or
 * a usage limit: only this wait is retried as soon as a slot frees, whatever its retry time.
 */
export function isAgentSlotWait(waiting: WorkspaceState["waiting"]): boolean {
  return waiting?.reason.startsWith(SLOT_WAIT) ?? false;
}
