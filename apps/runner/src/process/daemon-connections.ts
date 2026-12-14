import { execFile } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";

/**
 * Which of these processes have a client connected right now, for telling a busy build daemon
 * (Gradle, Kotlin) from an idle one. `undefined` when it can't be told: the caller then keeps
 * every daemon. A daemon's client holds a TCP connection to it for the whole build, so an
 * established connection means busy, and none means idle.
 */
export type DaemonConnections = (
  pids: readonly number[],
) => Promise<ReadonlySet<number> | undefined>;

function run(file: string, args: string[], timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => (error && !stdout ? reject(error) : resolve(stdout)),
    );
  });
}

/** PowerShell: the process ids that own established TCP connections. */
export const WINDOWS_CONNECTIONS =
  "Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess }";

/** Parse the lines of the PowerShell query (one pid per line). */
export function parseWindowsOwners(output: string): Set<number> {
  const pids = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    const pid = Number(line.trim());
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return pids;
}

/**
 * Parse `/proc/net/tcp` (or `tcp6`): the socket inodes with an established connection (`01`).
 * A line is `sl local_address rem_address st ... uid timeout inode ...`.
 */
export function parseProcNetTcp(text: string): Set<string> {
  const inodes = new Set<string>();
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10) continue;
    if (fields[3] !== "01") continue;
    const inode = fields[9];
    if (inode && inode !== "0") inodes.add(inode);
  }
  return inodes;
}

/** Parse `socket:[123]` fd links into the socket inodes a process holds. */
export function parseSocketLink(target: string): string | null {
  const match = /^socket:\[(\d+)\]$/.exec(target);
  return match?.[1] ?? null;
}

/** Parse `lsof -Fp` output (`p<pid>` lines) into pids. */
export function parseLsofPids(output: string): Set<number> {
  const pids = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("p")) continue;
    const pid = Number(line.slice(1));
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return pids;
}

async function linuxConnections(pids: readonly number[]): Promise<Set<number>> {
  const established = new Set<string>();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const text = await readFile(file, "utf8").catch(() => "");
    for (const inode of parseProcNetTcp(text)) established.add(inode);
  }
  const busy = new Set<number>();
  await Promise.all(
    pids.map(async (pid) => {
      const fds = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
      for (const fd of fds) {
        const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "");
        const inode = parseSocketLink(target);
        if (inode && established.has(inode)) {
          busy.add(pid);
          return;
        }
      }
    }),
  );
  return busy;
}

async function windowsConnections(pids: readonly number[]): Promise<Set<number>> {
  const owners = parseWindowsOwners(
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_CONNECTIONS]),
  );
  return new Set(pids.filter((pid) => owners.has(pid)));
}

async function macConnections(pids: readonly number[]): Promise<Set<number>> {
  // lsof exits 1 when nothing matches, which is an idle set, not a failure.
  const out = await run("lsof", [
    "-nP",
    "-a",
    "-p",
    pids.join(","),
    "-iTCP",
    "-sTCP:ESTABLISHED",
    "-Fp",
  ]).catch(() => "");
  return parseLsofPids(out);
}

/** Read the connections of `pids`; never throws, `undefined` when unknown. */
export const readDaemonConnections: DaemonConnections = async (pids) => {
  if (pids.length === 0) return new Set();
  try {
    if (process.platform === "win32") return await windowsConnections(pids);
    if (process.platform === "linux") return await linuxConnections(pids);
    return await macConnections(pids);
  } catch {
    return undefined;
  }
};
