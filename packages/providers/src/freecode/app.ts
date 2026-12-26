import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { classify, runCommand } from "../util/exec";
import { powershell } from "../util/powershell";

/** Reopening more often than this would fight a user who closes the app on purpose. */
const REOPEN_MS = 10 * 60_000;
/** Windows creates the window a moment after the process starts: hide it once it exists. */
const HIDE_RETRY_MS = [2_000, 4_000, 8_000];

/**
 * Hides every freecode window that is minimized, and only those: a window the user has open is
 * not minimized, so it stays. SW_HIDE (0) takes the window off the taskbar without activating it.
 * Prints how many were hidden.
 */
const HIDE_MINIMIZED = `
Add-Type -Namespace CodeDen -Name Win -MemberDefinition '
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);'
$hidden = 0
foreach ($p in Get-Process -Name freecode -ErrorAction SilentlyContinue) {
  $h = $p.MainWindowHandle
  if ($h -ne [IntPtr]::Zero -and [CodeDen.Win]::IsIconic($h)) {
    [void][CodeDen.Win]::ShowWindow($h, 0)
    $hidden++
  }
}
Write-Output $hidden
`;

/** Runs a PowerShell script and returns its output; "" when it can't run. */
export type PowerShellRun = (script: string) => Promise<string>;

export interface FreecodeAppOptions {
  /** The installed app (default: where its installer puts it). */
  path?: string | null;
  /** Its file that exists only while the app is open (default: Chromium's lock file). */
  lock?: string | null;
  launch?: (path: string) => void;
  /** Runs the window-hiding script (default: PowerShell on Windows, nothing elsewhere). */
  run?: PowerShellRun;
}

/** The freecode desktop app itself: whether it is open, and opening it out of the way. */
export class FreecodeApp {
  readonly path: string | null;
  private readonly lock: string | null;
  private readonly launch: (path: string) => void;
  private readonly run: PowerShellRun;
  private openedAt = 0;

  constructor(options: FreecodeAppOptions = {}) {
    this.path = options.path === undefined ? defaultPath() : options.path;
    this.lock = options.lock === undefined ? defaultLock() : options.lock;
    this.launch = options.launch ?? launchMinimized;
    this.run = options.run ?? runPowerShell;
  }

  installed(): boolean {
    return this.path !== null && existsSync(this.path);
  }

  /** False only when it is known to be closed; its agent can't be working then. */
  closed(): boolean {
    return this.lock !== null && !existsSync(this.lock);
  }

  /** Open the app minimized if it is closed. Returns whether it was started. */
  open(now = Date.now()): boolean {
    if (!this.path || !this.installed() || !this.closed()) return false;
    if (now - this.openedAt < REOPEN_MS) return false;
    this.openedAt = now;
    this.launch(this.path);
    void this.hideAfterStart(0);
    return true;
  }

  /**
   * Takes its minimized window off the taskbar. Does nothing unless the app is running. Never
   * throws; returns whether a window was hidden.
   */
  async hideMinimized(): Promise<boolean> {
    if (!this.installed() || this.closed()) return false;
    const out = await this.run(HIDE_MINIMIZED).catch(() => "");
    return Number.parseInt(out.trim(), 10) > 0;
  }

  /** After a start the window may not exist yet: retry a few times, stopping once hidden. */
  private async hideAfterStart(attempt: number): Promise<void> {
    if (attempt >= HIDE_RETRY_MS.length) return;
    await new Promise((resolve) => setTimeout(resolve, HIDE_RETRY_MS[attempt]).unref());
    if (await this.hideMinimized()) return;
    await this.hideAfterStart(attempt + 1);
  }
}

async function runPowerShell(script: string): Promise<string> {
  if (process.platform !== "win32") return "";
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const result = await runCommand(
    classify(powershell(), true),
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
    { timeoutMs: 15_000 },
  );
  return result.error || result.timedOut ? "" : result.stdout;
}

export function launchMinimized(path: string): void {
  // `start /min` is the only way to ask Windows for a window that stays in the taskbar. Its first
  // quoted word is the window's title, so the command line is written out as it must arrive.
  const child =
    process.platform === "win32"
      ? spawn("cmd.exe", ["/d", "/s", "/c", `"start "" /min "${path}""`], {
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
