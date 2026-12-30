import { availableParallelism, freemem } from "node:os";
import type { MachinePressure } from "./machine-pressure";

/**
 * Heavy-build admission: per project (`maxConcurrentBuilds` in `.codeden/project.json`) and
 * machine-wide (`limits.buildLanes`, #100). One instance is shared by the session checks loop
 * and the factory's merge-gate checks, so both count against the same slots.
 *
 * The machine-wide budget is a safety valve, not a throughput ceiling: it stops nine projects
 * from running nine Gradle builds on six cores, while Automatic stays generous enough for the
 * concurrency a busy box already has. Projects take turns, so none monopolises it.
 */

/** A heavy build can hold a couple of GB: what Automatic assumes each needs. */
export const BUILD_MEMORY_BYTES = 2 * 1024 ** 3;
/** Memory kept free before another build starts: the OS, CodeDen and the user's apps. */
export const BUILD_MEMORY_RESERVE_BYTES = 1024 ** 3;

/** What Automatic reads from the machine. */
export interface BuildMachine {
  /** Memory the OS can hand out now, in bytes. */
  freeBytes: number;
  /** Logical processor cores. */
  cores: number;
}

/**
 * The lanes Automatic allows. One heavy build per core but one, so the server, the UI and the
 * OS keep a core (five on a six-core box), never fewer than two when the box has two cores
 * (one project's factory must not be starved), and never more than free memory backs at about
 * two GB a build beside a one GB reserve. At least one.
 */
export function automaticBuildLanes(
  machine: BuildMachine = { freeBytes: freememSafely(), cores: availableParallelism() },
): number {
  const byCores = Math.max(machine.cores >= 2 ? 2 : 1, machine.cores - 1);
  // A safety valve, not a throttle: free memory only trims it to one when the box is nearly
  // out, instead of lowering the concurrency a busy machine already runs at.
  const byMemory = machine.freeBytes >= BUILD_MEMORY_RESERVE_BYTES ? byCores : 1;
  return Math.max(1, Math.min(byCores, byMemory));
}

function freememSafely(): number {
  try {
    return freemem();
  } catch {
    return BUILD_MEMORY_BYTES * 4;
  }
}

/** The lanes a setting means: its number, or what Automatic allows this machine now. */
export function resolveBuildLanes(setting: "auto" | number): number {
  return setting === "auto" ? automaticBuildLanes() : setting;
}

/** Where a waiting run is, for the card or note that shows it. */
export interface BuildPlace {
  /** Place in its project's line (1 is next). */
  project: number;
  /** Runs ahead of it in the machine-wide line by the turn-taking rule (0 is next). */
  ahead: number;
  /** Heavy builds allowed at once across every project. */
  lanes: number;
  /** Every lane is taken, so the machine-wide line is part of why it waits. */
  global: boolean;
  /** Cached machine-pressure signal holding new builds. */
  pressure?: MachinePressure;
}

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
  place?: (place: BuildPlace) => void;
  /** The place last reported, so an unchanged one isn't reported again. */
  at?: BuildPlace;
  /** It holds a slot now (set when granted, cleared when given back). */
  held: boolean;
  resolve: (granted: boolean) => void;
}

export class BuildLanes {
  private readonly projects = new Map<string, { active: number; waiting: Waiter[] }>();
  /** Heavy builds holding a machine-wide lane now. */
  private active = 0;
  /** The project a lane last went to: the next one starts after it (turn-taking). */
  private lastProject: string | null = null;

  /**
   * `limitOf` is a project's build limit, read when a slot is asked for or given back.
   * `lanesOf` is the machine-wide lane count, read the same way; absent: no machine-wide cap.
   */
  private readonly unsubscribePressure?: () => void;

  constructor(
    private readonly limitOf: (projectId: string) => number,
    private readonly lanesOf: () => number = () => Number.MAX_SAFE_INTEGER,
    private readonly pressureOf: () => MachinePressure | null = () => null,
    onPressureChange?: (listener: () => void) => () => void,
  ) {
    this.unsubscribePressure = onPressureChange?.(() => this.recheck());
  }

  stop(): void {
    this.unsubscribePressure?.();
  }

  /**
   * Take a build slot now or wait in line. `place` is told the waiter's place (in its project,
   * and in the machine-wide line) whenever it changes, for the card or note that shows it.
   */
  take(projectId: string, place?: (place: BuildPlace) => void): BuildLaneTicket {
    const state = this.projects.get(projectId) ?? { active: 0, waiting: [] };
    this.projects.set(projectId, state);
    let waiter: Waiter | undefined;
    const waiting = new Promise<boolean>((resolve) => {
      waiter = { place, held: false, resolve };
      state.waiting.push(waiter);
      this.admit();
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

  /** Recheck pressure and lane limits, admitting waiting runs as soon as capacity is available. */
  recheck(): void {
    this.admit();
  }

  /** The lanes now. */
  private lanes(): number {
    return Math.max(1, this.lanesOf());
  }

  /**
   * Let waiting runs in while lanes are free. When runs of several projects wait, projects
   * take turns: the next lane goes to the project after the one last served, so none takes the
   * machine. Within a project, oldest first.
   */
  private admit(): void {
    const lanes = this.lanes();
    this.report();
    while (!this.pressureOf() && this.active < lanes) {
      const projectId = this.nextProject();
      if (!projectId) break;
      const state = this.projects.get(projectId);
      const waiter = state?.waiting.shift();
      if (!state || !waiter) break;
      state.active += 1;
      this.active += 1;
      this.lastProject = projectId;
      waiter.held = true;
      waiter.resolve(true);
    }
    this.report();
  }

  /** The next project a lane goes to, by turn-taking, leaving out those at their own limit. */
  private nextProject(): string | undefined {
    const ids = [...this.projects.entries()]
      .filter(([id, state]) => state.waiting.length > 0 && state.active < this.limitOf(id))
      .map(([id]) => id);
    if (ids.length === 0) return undefined;
    const last = this.lastProject ? ids.indexOf(this.lastProject) : -1;
    return ids[(last + 1) % ids.length];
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
      this.settle(projectId);
      this.report();
      return;
    }
    waiter.held = false;
    state.active = Math.max(0, state.active - 1);
    this.active = Math.max(0, this.active - 1);
    this.admit();
  }

  private settle(projectId: string): void {
    const state = this.projects.get(projectId);
    if (state && state.active === 0 && state.waiting.length === 0) this.projects.delete(projectId);
  }

  /**
   * The order the turn-taking rule would take the line in, from where it is now: the same
   * rule admission follows, so a run's place in it is what it shows as runs ahead.
   */
  private fairOrder(): Waiter[] {
    const pools = new Map<string, Waiter[]>();
    for (const [id, state] of this.projects) {
      if (state.waiting.length > 0) pools.set(id, [...state.waiting]);
    }
    const ids = [...pools.keys()];
    const order: Waiter[] = [];
    let last = this.lastProject ? ids.indexOf(this.lastProject) : -1;
    while (order.length < this.totalWaiting()) {
      let taken = false;
      for (let i = 1; i <= ids.length; i++) {
        const id = ids[(last + i + ids.length) % ids.length] as string;
        const next = pools.get(id)?.shift();
        if (!next) continue;
        order.push(next);
        last = ids.indexOf(id);
        taken = true;
        break;
      }
      if (!taken) break;
    }
    return order;
  }

  private totalWaiting(): number {
    let total = 0;
    for (const state of this.projects.values()) total += state.waiting.length;
    return total;
  }

  /** Say each waiting run's place (in its project and machine-wide) when it changed. */
  private report(): void {
    const lanes = this.lanes();
    const global = this.active >= lanes;
    const pressure = this.pressureOf() ?? undefined;
    const order = this.fairOrder();
    for (const state of this.projects.values()) {
      state.waiting.forEach((w, i) => {
        const next: BuildPlace = {
          project: i + 1,
          ahead: order.indexOf(w),
          lanes,
          global,
          pressure,
        };
        const at = w.at;
        if (
          at &&
          at.project === next.project &&
          at.ahead === next.ahead &&
          at.lanes === next.lanes &&
          at.global === next.global &&
          JSON.stringify(at.pressure) === JSON.stringify(next.pressure)
        )
          return;
        w.at = next;
        w.place?.(next);
      });
    }
  }
}
