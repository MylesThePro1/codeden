import os from "node:os";

/** `CODEDEN_RUNNER_PRIORITY` values and the OS priority each one sets. */
const LEVELS: Readonly<Record<string, number>> = {
  below_normal: os.constants.priority.PRIORITY_BELOW_NORMAL,
  low: os.constants.priority.PRIORITY_LOW,
};

/**
 * Lower the runner's CPU priority when `CODEDEN_RUNNER_PRIORITY` asks for it. Everything the
 * runner starts (agents, shells, builds, test runs) inherits it, so many agents can use every
 * idle core while the person's own apps still come first. Unset or `normal`: unchanged.
 * Returns what was applied, for the log; never throws.
 */
export function applyRunnerPriority(env: NodeJS.ProcessEnv = process.env): string | null {
  const wanted = env.CODEDEN_RUNNER_PRIORITY?.trim().toLowerCase();
  if (!wanted || wanted === "normal") return null;
  const level = LEVELS[wanted];
  if (level === undefined)
    return `priority: unknown CODEDEN_RUNNER_PRIORITY "${wanted}", left normal`;
  try {
    os.setPriority(level);
    return `priority: ${wanted} (agents and builds inherit it)`;
  } catch (error) {
    return `priority: could not set ${wanted}: ${error instanceof Error ? error.message : String(error)}`;
  }
}
