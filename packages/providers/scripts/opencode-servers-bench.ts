/**
 * Memory and start-time bench for sharing OpenCode servers between sessions (issue #170).
 *
 *   node --import tsx packages/providers/scripts/opencode-servers-bench.ts --sessions 10,20 --label after
 *
 * Opens N real OpenCode sessions at once (real `opencode` binary, isolated OpenCode home so the
 * user's data is untouched), waits for them to settle, then reports the start time and the RSS
 * of this process's whole process tree. Closes every session and checks that no OpenCode
 * process is left. It only uses the public adapter API, so the same file runs on the base
 * commit (one server per session) and on the sharing branch.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import type { ProviderSession } from "../src/adapter";
import { OpenCodeAdapter } from "../src/opencode/adapter";

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const counts = (option("sessions") ?? "10,20")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0);
const label = option("label") ?? "run";

// An isolated OpenCode home: no user config, credentials or sessions are read or written.
const home = mkdtempSync(join(tmpdir(), "codeden-oc-bench-home-"));
for (const name of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) {
  process.env[name] = join(home, name.toLowerCase());
}
process.env.XDG_DATA_HOME = join(home, "data");
process.env.XDG_CONFIG_HOME = join(home, "config");
process.env.XDG_CACHE_HOME = join(home, "cache");
process.env.XDG_STATE_HOME = join(home, "state");
process.env.OPENCODE_DISABLE_AUTOUPDATE = "1";

interface TreeUse {
  rssBytes: number;
  processes: number;
  pids: { pid: number; name: string }[];
}

/** Working set of a process and every descendant, from the OS process table. */
function treeUse(rootPid: number): TreeUse {
  if (process.platform === "win32") {
    const script =
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,Name | ConvertTo-Json -Compress";
    let out = "";
    // pwsh where installed, else Windows PowerShell (a bare `powershell` can be a .cmd shim).
    for (const shell of ["pwsh", "powershell.exe"]) {
      try {
        out = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], {
          maxBuffer: 64 * 1024 * 1024,
        }).toString();
        break;
      } catch (error) {
        if (shell === "powershell.exe") throw error;
      }
    }
    const parsed = JSON.parse(out || "[]") as
      | { ProcessId: number; ParentProcessId: number; WorkingSetSize: number; Name: string }
      | { ProcessId: number; ParentProcessId: number; WorkingSetSize: number; Name: string }[];
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const children = new Map<number, typeof rows>();
    for (const row of rows) {
      const list = children.get(row.ParentProcessId) ?? [];
      list.push(row);
      children.set(row.ParentProcessId, list);
    }
    let rssBytes = 0;
    let processes = 0;
    const pids: { pid: number; name: string }[] = [];
    // The bench's own tooling (the shell that reads the table, tsx's esbuild service) is not
    // part of the measured tree.
    const harness = new Set(["pwsh.exe", "powershell.exe", "esbuild.exe"]);
    const walk = (pid: number) => {
      for (const child of children.get(pid) ?? []) {
        if (harness.has(child.Name)) continue;
        rssBytes += child.WorkingSetSize;
        processes++;
        pids.push({ pid: child.ProcessId, name: child.Name });
        walk(child.ProcessId);
      }
    };
    walk(rootPid);
    return { rssBytes, processes, pids };
  }
  const out = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], {
    maxBuffer: 64 * 1024 * 1024,
  }).toString();
  const rows = out
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter((row) => row.length === 3) as number[][];
  const children = new Map<number, number[][]>();
  for (const row of rows) {
    const parent = row[1] ?? 0;
    const list = children.get(parent) ?? [];
    list.push(row);
    children.set(parent, list);
  }
  let rssBytes = 0;
  let processes = 0;
  const pids: { pid: number; name: string }[] = [];
  const walk = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      rssBytes += (child[2] ?? 0) * 1024;
      processes++;
      pids.push({ pid: child[0] ?? 0, name: "process" });
      walk(child[0] ?? 0);
    }
  };
  walk(rootPid);
  return { rssBytes, processes, pids };
}

const mb = (bytes: number) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const results: unknown[] = [];

for (const count of counts) {
  const dirs = Array.from({ length: count }, (_, i) =>
    mkdtempSync(join(tmpdir(), `codeden-oc-bench-${i}-`)),
  );
  const adapter = new OpenCodeAdapter();
  const sessions: ProviderSession[] = [];
  const durations: number[] = [];
  const began = performance.now();
  try {
    await Promise.all(
      dirs.map(async (cwd, i) => {
        const at = performance.now();
        const session = await adapter.openSession({
          sessionId: `bench-${count}-${i}`,
          role: "agent",
          cwd,
          autonomy: "auto",
          mcpServers: [],
          additionalDirectories: [],
          planMode: false,
          // Keep every server while the bench measures.
          idleSuspendMs: 0,
        } satisfies SessionOptions);
        durations.push(performance.now() - at);
        sessions.push(session);
      }),
    );
    const startMs = performance.now() - began;
    // Let the servers finish loading their providers and models, as an opened session would.
    await sleep(3000);
    const use = treeUse(process.pid);
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))];
    const result = {
      label,
      sessions: count,
      startMs: Math.round(startMs),
      sessionP50Ms: Math.round(durations[Math.floor(durations.length / 2)] ?? 0),
      sessionP95Ms: Math.round(p95 ?? 0),
      treeRssMb: mb(use.rssBytes),
      treeProcesses: use.processes,
      tree: use.pids.map((p) => p.name),
    };
    results.push(result);
    console.log(JSON.stringify(result));
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
    const deadline = Date.now() + 30_000;
    while (treeUse(process.pid).processes > 0 && Date.now() < deadline) await sleep(250);
    const left = treeUse(process.pid);
    console.log(
      JSON.stringify({
        label,
        sessions: count,
        leftoverProcesses: left.processes,
        ...(left.processes ? { leftover: left.pids } : {}),
      }),
    );
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
}

rmSync(home, { recursive: true, force: true });
console.log(JSON.stringify({ label, results }));
