import { adaptiveStartBudgetMs } from "./start-budget";

/**
 * The deadline for one `session.send` (#280). Its clock starts when the server hands the
 * command over, and it covers the runner's checkpoint wait and the provider's own send - not
 * just the provider call - so a fixed 30 s charged a slow checkpoint to the send and failed a
 * turn that was merely waiting. It is sized like a start from the same load signals, with a
 * floor that covers a checkpoint plus the provider's own timeout and a cap at the runner
 * watchdog's stuck threshold, past which the watchdog, not this deadline, is the authority.
 */

/** Never shorter, however fast recent sends were. */
export const SESSION_SEND_FLOOR_MS = 120_000;
/** Never longer: a runner that stopped answering is the watchdog's to notice. */
export const SESSION_SEND_CAP_MS = 5 * 60_000;

export interface SessionSendBudgetInput {
  /** Recent measured `session.send` round trips (p95), checkpoint waits included. */
  measuredP95Ms?: number;
  /** Sends in flight or about to be (shared turn slots busy). */
  activeSends?: number;
  /** Usable cores; fewer cores send slower, so they are given more room. */
  cores?: number;
}

/** The server's deadline for one `session.send`, from measured latency and current load. */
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
}): string {
  return (
    `step=${input.step} elapsed=${Math.round(input.elapsedMs)}ms ` +
    `budget=${Math.round(input.budgetMs)}ms`
  );
}
