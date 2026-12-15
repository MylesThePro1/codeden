import type { Session, StartStep as StartStepState } from "@codeden/contracts";
import type { SessionRepo } from "./repo";

/**
 * What a start is doing, recorded on the session while it starts (its workspace's `startStep`)
 * so the user sees the real step instead of a silent "Starting". A step that doesn't change
 * for `START_STUCK_MS` is a stuck start: it explains itself and offers Retry, which continues
 * the same session.
 */

/** A start whose step hasn't changed for this long is stuck. */
export const START_STUCK_MS = 10 * 60_000;

/** Statuses in which a start (or a resume of a session) can be on its way. */
const STARTING = new Set(["created", "queued", "starting", "running"]);

export type StartStepName = StartStepState["step"];

/** The plain name of a step, for notes and messages. */
export function startStepLabel(step: StartStepName): string {
  switch (step) {
    case "slot":
      return "waiting for a free agent slot";
    case "workspace":
      return "making the workspace";
    case "setup":
      return "running setup";
    case "agent":
      return "opening the agent";
  }
}

/**
 * Record the step a start is at. The same step twice keeps its first time, so `since` means
 * "no progress since". Only a session that is still starting gets one.
 */
export function setStartStep(
  repo: SessionRepo,
  id: string,
  step: StartStepName,
  detail: string | null = null,
): void {
  const at = new Date().toISOString();
  repo.update(id, (s) => {
    if (!STARTING.has(s.status)) return s;
    const current = s.workspace?.startStep;
    if (current?.step === step && (current.detail ?? null) === detail) return s;
    return { ...s, workspace: { ...s.workspace, startStep: { step, detail, since: at } } };
  });
}

/** The start opened, failed or was stopped: no step is shown any more. */
export function clearStartStep(repo: SessionRepo, id: string): void {
  repo.update(id, (s) =>
    s.workspace?.startStep ? { ...s, workspace: { ...s.workspace, startStep: undefined } } : s,
  );
}

/** The step of a start that made no progress for `START_STUCK_MS`, or null. */
export function stuckStart(session: Session, now = Date.now()): StartStepState | null {
  const step = session.workspace?.startStep;
  if (!step || !STARTING.has(session.status)) return null;
  return now - Date.parse(step.since) >= START_STUCK_MS ? step : null;
}

/** Why a start with no progress is marked failed, and what its Retry does. */
export function stuckStartMessage(step: StartStepState): string {
  return `The start made no progress for 10 minutes while ${startStepLabel(step.step)}. It may be stuck on a busy computer. Retry: it continues this session, never a new one.`;
}
