import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { armQuitTimer } from "../src/main/quit-timer";
import { WATCHDOG_SCRIPT } from "../src/main/watchdog-script";

const children: ChildProcess[] = [];
const dirs: string[] = [];

type Mode = "open" | "close" | "cancel" | "exit";

/**
 * A stand-in app: it spawns the watchdog as its own child (as the real app does), then
 * behaves like the mode says. `open` keeps its pipe, `close` closes it (what Electron does at
 * Node teardown), `cancel` cancels the watchdog, `exit` quits at once.
 */
function appWithWatchdog(
  mode: Mode,
  ms = 500,
  opts: { logFile?: string; pidFile?: string } = {},
): ChildProcess {
  const script = `
    const { writeFileSync } = require("node:fs");
    const { spawn } = require("node:child_process");
    const args = ["-e", process.env.DOG_SCRIPT, String(process.pid), String(process.env.DOG_MS)];
    if (process.env.DOG_LOG) args.push(process.env.DOG_LOG);
    const dog = spawn(process.execPath, args, { stdio: ["pipe", "ignore", "ignore"] });
    if (process.env.DOG_PID_FILE) writeFileSync(process.env.DOG_PID_FILE, String(dog.pid));
    if (process.env.DOG_MODE === "close") dog.stdin.end();
    else if (process.env.DOG_MODE === "cancel") dog.stdin.end("x");
    else if (process.env.DOG_MODE === "exit") { dog.unref(); process.exit(0); }
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["-e", script], {
    stdio: "ignore",
    env: {
      ...process.env,
      DOG_SCRIPT: WATCHDOG_SCRIPT,
      DOG_MS: String(ms),
      DOG_MODE: mode,
      ...(opts.logFile ? { DOG_LOG: opts.logFile } : {}),
      ...(opts.pidFile ? { DOG_PID_FILE: opts.pidFile } : {}),
    },
  });
  children.push(child);
  return child;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "codeden-quit-watchdog-"));
  dirs.push(dir);
  return dir;
}

const exited = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

async function waitUntil(check: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`condition not met within ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the quit watchdog process", () => {
  it("ends its app when the deadline passes", async () => {
    const app = appWithWatchdog("open", 500);
    await exited(app);
    // On Windows the kill is a terminate (exit code), elsewhere a SIGKILL signal.
    expect(app.signalCode ?? app.exitCode).not.toBeNull();
  }, 15_000);

  it("keeps watching after the pipe closes, and ends an app that never exits", async () => {
    const app = appWithWatchdog("close", 500);
    if (process.platform === "win32") {
      // Windows has no parent link to watch: closing the pipe stands it down, as before.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(app.exitCode).toBeNull();
      expect(app.signalCode).toBeNull();
    } else {
      await exited(app);
      expect(app.signalCode).toBe("SIGKILL");
    }
  }, 15_000);

  it("stands down on a cancel without ending the app", async () => {
    const app = appWithWatchdog("cancel", 500);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(app.exitCode).toBeNull();
    expect(app.signalCode).toBeNull();
  }, 15_000);

  it("stands down once the app has exited, without killing anything", async () => {
    const dir = tempDir();
    const pidFile = join(dir, "dog.pid");
    const app = appWithWatchdog("exit", 30_000, { pidFile });
    await exited(app);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    await waitUntil(() => !alive(pid), 5_000);
  }, 15_000);

  it.skipIf(process.platform === "win32")(
    "never kills a process that is not its parent",
    async () => {
      const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      children.push(other);
      const dog = spawn(process.execPath, ["-e", WATCHDOG_SCRIPT, String(other.pid), "500"], {
        stdio: ["pipe", "ignore", "ignore"],
      });
      children.push(dog);
      dog.stdin?.end();
      await exited(dog);
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    },
    15_000,
  );

  it("leaves a named line in the log before it ends the app", async () => {
    const logFile = join(tempDir(), "desktop.log");
    const app = appWithWatchdog("open", 500, { logFile });
    await exited(app);
    expect(readFileSync(logFile, "utf8")).toContain(
      "app: quit watchdog: the app did not exit within 1 s; ending it",
    );
  }, 15_000);
});

describe("the in-process quit timer", () => {
  afterEach(() => vi.useRealTimers());

  it("forces the exit when quitting hangs", () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const exit = vi.fn();
    armQuitTimer(45_000, (message) => log.push(message), exit);
    vi.advanceTimersByTime(44_999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(log).toEqual(["app: still quitting after 45 s; exiting now"]);
  });

  it("does nothing when the quit finishes first", () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const timer = armQuitTimer(45_000, () => {}, exit);
    clearTimeout(timer);
    vi.advanceTimersByTime(60_000);
    expect(exit).not.toHaveBeenCalled();
  });
});
