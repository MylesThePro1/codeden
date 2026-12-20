import { adaptiveStartBudgetMs } from "./start-budget";

/**
 * The deadlines for one `session.send` (#280). A send can wait a long time on the runner
 * before the provider sees it: the previous turn's checkpoint chain, or a provider still
 * finishing its turn. That wait is not the send's time, so it has its own allowance, and the
 * send's own deadline is armed only when the runner reports it dequeued (`RunnerProgress`).
 * Both are sized like a start from the same load signals: the recent measured latency of
 * their own phase, the sends in flight, and the machine's core count, within a floor and a
 * cap. The cap is the runner watchdog's stuck threshold, past which the watchdog, not these
 * deadlines, is the authority.
 */

/** Never shorter, however fast recent sends were. */
export const SESSION_SEND_FLOOR_MS = 120_000;
/** Never longer: a runner that stopped answering is the watchdog's to notice. */
export const SESSION_SEND_CAP_MS = 5 * 60_000;

export interface SessionSendBudgetInput {
  /** Recent measured latency of the phase being sized (the wait, or the send itself). */
  measuredP95Ms?: number;
  /** Sends in flight or about to be (shared turn slots busy). */
  activeSends?: number;
  /** Usable cores; fewer cores send slower, so they are given more room. */
  cores?: number;
}

/** One phase's deadline for a `session.send`, from its measured latency and current load. */
export function adaptiveSessionSendBudgetMs(input: SessionSendBudgetInput = {}): number {
  return adaptiveStartBudgetMs({
    floorMs: SESSION_SEND_FLOOR_MS,
    capMs: SESSION_SEND_CAP_MS,
    measuredP95Ms: input.measuredP95Ms,
    activeStarts: input.activeSends,
    cores: input.cores,
  });
}

/** The step/elapsed/budget line a send timeout reports (#280, as #114 does for starts). */
export function sendTimeoutDetail(input: {
  step: string;
  elapsedMs: number;
  budgetMs: number;
  /** Time the command waited before the step, when the runner reported it. */
  waitedMs?: number;
}): string {
  const waited = input.waitedMs !== undefined ? ` waited=${Math.round(input.waitedMs)}ms` : "";
  return (
    `step=${input.step} elapsed=${Math.round(input.elapsedMs)}ms ` +
    `budget=${Math.round(input.budgetMs)}ms${waited}`
  );
}
