import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A run's temp folder: `codeden-t<pid of the run>-<random>`. Short, because the sockets made under
 * it (tsx opens one) have to stay within macOS's 104 characters.
 */
const RUN_DIR = /^codeden-t(\d+)-/;

/**
 * Give this test run one temp folder of its own, removed when the run's process exits. The tests
 * and the processes they start make their temp folders under `os.tmpdir()`, which reads the
 * variables set here on every call, so whatever they leave behind goes with it.
 *
 * The folder's path is canonical: the server and runner canonicalise paths with `realpath`, and
 * tests compare them with paths under `os.tmpdir()`. On CI runners the OS temp folder is not: macOS
 * uses `/var/folders/...` (a symlink to `/private/var/...`) and Windows an 8.3 short name
 * (`C:\Users\RUNNER~1\...`).
 *
 * Call it in the run's main process, before its workers start (the root Vitest config and
 * Playwright's global setup do); later calls do nothing, as Vitest evaluates its config once per
 * project.
 */
export function setUpRunTempDir(): void {
  const run = globalThis as { codedenRunTempDir?: string };
  if (run.codedenRunTempDir) return;
  const osTemp = realpathSync.native(tmpdir());
  removeDeadRuns(osTemp);
  const dir = mkdtempSync(join(osTemp, `codeden-t${process.pid}-`));
  run.codedenRunTempDir = dir;
  for (const name of process.platform === "win32" ? ["TEMP", "TMP"] : ["TMPDIR"]) {
    process.env[name] = dir;
  }
  // On exit rather than in a global teardown: Vitest runs those before it stops its workers,
  // which still have databases open.
  process.once("exit", () => remove(dir, 20));
}

/** Remove the folders of runs that were killed, or that Windows still held when they exited. */
function removeDeadRuns(osTemp: string): void {
  for (const name of readdirSync(osTemp)) {
    const pid = RUN_DIR.exec(name)?.[1];
    if (pid && !isAlive(Number(pid))) remove(join(osTemp, name), 1);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * Windows keeps a process's working directory busy for a moment after the process is gone, so
 * retry, 250 ms apart. What still can't be removed is left for the next run.
 */
function remove(dir: string, attempts: number): void {
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      if (attempt >= attempts) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}
