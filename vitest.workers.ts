import { availableParallelism, cpus } from "node:os";

/** Below this share of idle CPU time the machine counts as busy. */
export const BUSY_IDLE_SHARE = 0.5;

/** The share of the machine's CPU time that was idle over the next `ms` (0 to 1). */
export async function idleShare(ms: number): Promise<number> {
  const sample = () =>
    cpus().reduce(
      (sum, { times: t }) => ({
        idle: sum.idle + t.idle,
        all: sum.all + t.user + t.nice + t.sys + t.idle + t.irq,
      }),
      { idle: 0, all: 0 },
    );
  const before = sample();
  await new Promise((resolve) => setTimeout(resolve, ms));
  const after = sample();
  const all = after.all - before.all;
  return all > 0 ? (after.idle - before.idle) / all : 1;
}

/**
 * The worker cap for a machine that was `idle` (0 to 1) over one sample: none when it is not
 * busy, else a quarter of the CPUs' worth, at least 2. One sample decides for every project,
 * so they all resolve the same `maxWorkers`.
 */
export function maxWorkersForIdle(
  idle: number,
  cores: number = availableParallelism(),
): number | undefined {
  if (idle >= BUSY_IDLE_SHARE) return undefined;
  return Math.max(2, Math.floor(cores / 4));
}
