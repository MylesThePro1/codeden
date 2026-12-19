/**
 * The quit watchdog's script (run as Node.js): after `ms`, end `pid` unless the app has
 * cancelled it or is already gone.
 *
 * The app's stdin pipe closing does not mean the app exited: Electron tears down the Node
 * environment's handles before native shutdown finishes, and native shutdown is exactly what
 * can hang. So on macOS and Linux the watchdog keeps its deadline after the pipe closes,
 * stands down only once the app is no longer its parent (an orphan gets a new parent), and
 * kills only while the app is still its parent, so it can never hit a process that reused
 * the pid. A cancel writes a byte, which stands it down at once. Windows has no parent link
 * to watch, so there the pipe closing still stands it down, as before.
 *
 * Arguments: `<pid> <ms> [logFile]`.
 */
export const WATCHDOG_SCRIPT = `
const [pidArg, msArg, logFile] = process.argv.slice(1);
const pid = Number(pidArg);
const ms = Number(msArg);
const windows = process.platform === "win32";
const stillParent = () => { try { return process.ppid === pid; } catch { return false; } };
const standDown = () => { clearTimeout(deadline); clearInterval(watch); process.exit(0); };
const deadline = setTimeout(() => {
  if (windows || stillParent()) {
    if (logFile) {
      try {
        require("node:fs").appendFileSync(
          logFile,
          new Date().toISOString() + " app: quit watchdog: the app did not exit within " + Math.round(ms / 1000) + " s; ending it\\n",
        );
      } catch {}
    }
    try { process.kill(pid, "SIGKILL"); } catch {}
  }
  process.exit(0);
}, ms);
const watch = setInterval(() => { if (!stillParent()) standDown(); }, 250);
process.stdin.on("data", standDown);
process.stdin.on("error", () => {});
process.stdin.on("end", () => { if (windows) standDown(); });
process.stdin.resume();
`;
