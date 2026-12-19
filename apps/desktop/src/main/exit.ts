import { spawn } from "node:child_process";
import { app } from "electron";
import { WATCHDOG_SCRIPT } from "./watchdog-script";

/** How long `app.exit` gets before the process ends itself. */
const EXIT_GRACE_MS = 5_000;

/**
 * Exit now. `app.exit` can stall when a quit is already under way (a slow quit that a failed
 * startup then tries to cut short), so if the process is still alive shortly after, it ends
 * itself: an app that was asked to quit must never stay running.
 */
export function forceExit(code: number): void {
  app.exit(code);
  setTimeout(() => process.kill(process.pid, "SIGKILL"), EXIT_GRACE_MS);
}

/**
 * Start a separate process that ends this one after `ms` if it hasn't exited by then. Unlike a
 * timer in this process, it still works when the main thread is stuck in native shutdown code.
 * It stands down at once when cancelled (e.g. before installing an update), and otherwise
 * after this process is really gone; `logFile` lets it leave a line there when it has to end
 * the app, since this process may no longer be able to log.
 */
export function armQuitWatchdog(
  ms: number,
  log: (message: string) => void,
  logFile?: string,
): { cancel(): void } {
  try {
    const child = spawn(
      process.execPath,
      ["-e", WATCHDOG_SCRIPT, String(process.pid), String(ms), logFile ?? ""],
      {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    child.on("error", (error) => log(`app: quit watchdog: ${String(error)}`));
    child.stdin?.on("error", () => {});
    child.unref();
    // A byte means cancel; closing the pipe without one means this process is exiting.
    return {
      cancel: () => {
        try {
          child.stdin?.end("x");
        } catch {
          // Already gone.
        }
      },
    };
  } catch (error) {
    log(`app: quit watchdog: ${String(error)}`);
    return { cancel: () => {} };
  }
}
