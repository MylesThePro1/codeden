import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Reopening more often than this would fight a user who closes the app on purpose. */
const REOPEN_MS = 10 * 60_000;

export interface FreecodeAppOptions {
  /** The installed app (default: where its installer puts it). */
  path?: string | null;
  /** Its file that exists only while the app is open (default: Chromium's lock file). */
  lock?: string | null;
  /** Opens the app (default: minimized, with the accessibility switch). */
  launch?: (path: string) => void;
}

/** The freecode desktop app itself: whether it is open, and opening it. */
export class FreecodeApp {
  readonly path: string | null;
  private readonly lock: string | null;
  private readonly launch: (path: string) => void;
  private openedAt = 0;

  constructor(options: FreecodeAppOptions = {}) {
    this.path = options.path === undefined ? defaultPath() : options.path;
    this.lock = options.lock === undefined ? defaultLock() : options.lock;
    this.launch = options.launch ?? launchMinimized;
  }

  installed(): boolean {
    return this.path !== null && existsSync(this.path);
  }

  /** False only when it is known to be closed; its agent can't be working then. */
  closed(): boolean {
    return this.lock !== null && !existsSync(this.lock);
  }

  /** Open the app if it is closed. Returns whether it was started. */
  open(now = Date.now()): boolean {
    if (!this.path || !this.installed() || !this.closed()) return false;
    if (now - this.openedAt < REOPEN_MS) return false;
    this.openedAt = now;
    this.launch(this.path);
    return true;
  }
}


/** The switch the app is started with: without it, the app does not expose its accessibility tree. */
const ACCESSIBILITY_SWITCH = "--force-renderer-accessibility";

export function launchMinimized(path: string): void {
  // `start /min` is the only way to ask Windows for a window that stays in the taskbar. Its first
  // quoted word is the window's title, so the command line is written out as it must arrive.
  const child =
    process.platform === "win32"
      ? spawn("cmd.exe", ["/d", "/s", "/c", `"start "" /min "${path}" ${ACCESSIBILITY_SWITCH}"`], {
          windowsHide: true,
          windowsVerbatimArguments: true,
          stdio: "ignore",
        })
      : spawn("open", ["-g", "-j", path], { stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

function defaultPath(): string | null {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    return local ? join(local, "Programs", "freecode", "freecode.exe") : null;
  }
  return process.platform === "darwin" ? "/Applications/freecode.app" : null;
}

function defaultLock(): string | null {
  const roaming = process.env.APPDATA;
  return process.platform === "win32" && roaming
    ? join(roaming, "freecode-desktop", "lockfile")
    : null;
}
