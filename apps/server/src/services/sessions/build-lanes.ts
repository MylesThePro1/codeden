/**
 * Heavy-build admission per project (`maxConcurrentBuilds` in `.codeden/project.json`): how many
 * check runs may work at once, and the line of those waiting, oldest first. One instance is
 * shared by the session checks loop and the factory's merge-gate checks, so both count against
 * the same slots (the global lanes of #100 would sit on top, not instead).
 */
export interface BuildLaneTicket {
  /** Resolves true when a slot is granted, false when let out of the line before it was. */
  granted: Promise<boolean>;
  /** Give the slot back, or leave the line. Safe to call more than once. */
  release(): void;
}

/** Builds at once for a project whose `.codeden/project.json` sets no limit (its default). */
export const DEFAULT_BUILD_LIMIT = 1;

/** One run waiting for a slot in its project's line. */
interface Waiter {
  place?: (place: number) => void;
  /** The place last reported, so an unchanged one isn't reported again. */
  at?: number;
  /** It holds a slot now (set when granted, cleared when given back). */
  held: boolean;
  resolve: (granted: boolean) => void;
}

export class BuildLanes {
  private readonly projects = new Map<string, { active: number; waiting: Waiter[] }>();

  /** `limitOf` is a project's build limit, read when a slot is asked for or given back. */
  constructor(private readonly limitOf: (projectId: string) => number) {}

  /**
   * Take a build slot now or wait in the project's line. `place` is told the waiter's place
   * (1 is next) whenever it changes, for the card or note that shows it.
   */
  take(projectId: string, place?: (place: number) => void): BuildLaneTicket {
    const state = this.projects.get(projectId) ?? { active: 0, waiting: [] };
    this.projects.set(projectId, state);
    let waiter: Waiter | undefined;
    const waiting = new Promise<boolean>((resolve) => {
      waiter = { place, held: false, resolve };
      if (state.active < this.limitOf(projectId)) {
        state.active += 1;
        waiter.held = true;
        resolve(true);
      } else {
        state.waiting.push(waiter);
        this.renumber(projectId);
      }
    });
    let released = false;
    return {
      granted: waiting,
      release: () => {
        if (released || !waiter) return;
        released = true;
        this.give(projectId, waiter, waiter.held);
      },
    };
  }

  /** Free a held slot (letting the line move up), or take a waiter out of the line. */
  private give(projectId: string, waiter: Waiter, holding: boolean): void {
    const state = this.projects.get(projectId);
    if (!state) return;
    if (!holding) {
      const index = state.waiting.indexOf(waiter);
      if (index === -1) return;
      state.waiting.splice(index, 1);
      waiter.resolve(false);
      this.renumber(projectId);
      this.settle(projectId);
      return;
    }
    waiter.held = false;
    state.active = Math.max(0, state.active - 1);
    const limit = this.limitOf(projectId);
    while (state.active < limit && state.waiting.length > 0) {
      const next = state.waiting.shift() as Waiter;
      state.active += 1;
      next.held = true;
      next.resolve(true);
    }
    this.renumber(projectId);
    this.settle(projectId);
  }

  private settle(projectId: string): void {
    const state = this.projects.get(projectId);
    if (state && state.active === 0 && state.waiting.length === 0) this.projects.delete(projectId);
  }

  /** Say each waiting run's place in line (1 is next) when it changed. */
  private renumber(projectId: string): void {
    const state = this.projects.get(projectId);
    if (!state) return;
    state.waiting.forEach((w, i) => {
      const place = i + 1;
      if (w.at === place) return;
      w.at = place;
      w.place?.(place);
    });
  }
}
