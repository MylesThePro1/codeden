import type { Usage } from "./job";

const MINUTE = 60_000;
/** Search tools: one that takes this long is reading the whole disk. */
const SEARCHES = new Set(["find", "grep", "egrep", "fgrep", "rg", "fd", "ls", "du", "tree"]);
const SEARCH_MS = 10 * MINUTE;
/** Anything else is stuck when it is this old and has kept a core at least half busy throughout. */
const STUCK_MS = 60 * MINUTE;
const BUSY_SHARE = 0.5;

/**
 * Whether a program an agent started has clearly run away, so that ending it can't lose anything.
 * Java isn't judged: build daemons serve many builds, live for hours and end by themselves. Nor is
 * the agent's own program (`own`).
 */
export function isRunaway(usage: Usage, own: ReadonlySet<string>, now = Date.now()): boolean {
  const age = now - usage.startedAt;
  if (own.has(usage.name) || /^javaw?$/.test(usage.name)) return false;
  if (SEARCHES.has(usage.name)) return age > SEARCH_MS;
  return age > STUCK_MS && usage.cpuMs > age * BUSY_SHARE;
}
