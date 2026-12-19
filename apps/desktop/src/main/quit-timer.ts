/**
 * The in-process quit deadline: if quitting is still going after `ms`, log it and force the
 * exit. It cannot fire when the main thread itself is stuck in native shutdown; the separate
 * watchdog process (`armQuitWatchdog` in `exit.ts`) covers that case. Clear the timer once the
 * quit finishes.
 */
export function armQuitTimer(
  ms: number,
  log: (message: string) => void,
  exit: (code: number) => void,
): NodeJS.Timeout {
  return setTimeout(() => {
    log(`app: still quitting after ${Math.round(ms / 1000)} s; exiting now`);
    exit(0);
  }, ms);
}
