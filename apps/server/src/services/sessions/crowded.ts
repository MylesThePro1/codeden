import os from "node:os";

/** With less of its memory free than this, or this little idle, a computer has nothing to spare. */
const LEAST_FREE = 0.1;
const LEAST_IDLE = 0.05;
/** Over this long, so that a short peak doesn't count. */
const WINDOW_MS = 15_000;

export interface Load {
  freeShare: number;
  /** All cores' time so far. */
  idleMs: number;
  totalMs: number;
}

export function readLoad(): Load {
  let idleMs = 0;
  let totalMs = 0;
  for (const { times } of os.cpus()) {
    idleMs += times.idle;
    totalMs += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { freeShare: os.freemem() / os.totalmem(), idleMs, totalMs };
}

/** Tells whether this computer is crowded, from how it did since a while ago. */
export function crowdedMeter(read: () => Load = readLoad, now: () => number = Date.now) {
  let from = { at: now(), load: read() };
  let isBusy = false;
  return (): boolean => {
    const load = read();
    if (now() - from.at >= WINDOW_MS) {
      const total = load.totalMs - from.load.totalMs;
      isBusy = total > 0 && (load.idleMs - from.load.idleMs) / total < LEAST_IDLE;
      from = { at: now(), load };
    }
    return isBusy || load.freeShare < LEAST_FREE;
  };
}
