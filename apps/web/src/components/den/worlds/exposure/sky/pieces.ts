import type { PipelineStep } from "@codeden/contracts";
import type { DenState, DenWork, WorkState } from "../../../model/engine";
import { type Day, minuteOf } from "./day";

/** One stay of a piece of work, in minutes of the day; `to` is null while it lasts. */
export interface Stay {
  step: PipelineStep;
  state: WorkState;
  from: number;
  to: number | null;
}

/** A piece of work as the plate records it: its part of this day. */
export interface Piece {
  id: string;
  work: DenWork;
  seed: number;
  /** When its arc begins today (midnight for work from an earlier day). */
  from: number;
  /** When it shipped or was dropped; null while it is in flight. */
  end: number | null;
  /** When it came into the state it is in now. */
  since: number;
  trail: Stay[];
}

export const isOver = (work: DenWork) => work.state === "done" || work.state === "dropped";

/**
 * Today's work, in minutes. `heldAt` is when the factory stopped, for work the engine calls halted
 * without saying since when.
 */
export function piecesOf(state: DenState, day: Day, heldAt: number | null): Piece[] {
  const pieces: Piece[] = [];
  for (const work of state.works) {
    const end = work.finishedAt === null ? null : minuteOf(day, work.finishedAt);
    if (end !== null && end < 0) continue;
    const from = Math.max(0, minuteOf(day, work.createdAt));
    const trail: Stay[] = [];
    for (const stay of work.trail) {
      const to = stay.to === null ? null : minuteOf(day, stay.to);
      if (to !== null && to <= 0) continue;
      const start = Math.max(0, minuteOf(day, stay.from));
      trail.push({ step: stay.step, state: stay.state, from: start, to });
    }
    if (trail.length === 0) trail.push({ step: work.step, state: work.state, from, to: end });
    closeOrHold(trail, work, heldAt);
    pieces.push({
      id: work.id,
      work,
      seed: work.seed,
      from: Math.min(from, trail[0]?.from ?? from),
      end,
      since: trail.at(-1)?.from ?? from,
      trail,
    });
  }
  return pieces;
}

/** Makes the last stay say what the work itself says: it is over, held, or as it is now. */
function closeOrHold(trail: Stay[], work: DenWork, heldAt: number | null): void {
  const last = trail.at(-1);
  if (!last || last.to !== null || isOver(work)) return;
  if (work.state !== "halted" || last.state === "halted" || heldAt === null) {
    last.state = work.state;
    return;
  }
  last.to = Math.max(last.from, heldAt);
  trail.push({ step: work.step, state: "halted", from: last.to, to: null });
}
