/**
 * Performance at scale, on one machine: a real server and runner (Fake provider) with N
 * sessions, and a home with many workspaces for the storage meter.
 *
 *   node --import tsx apps/server/scripts/perf-bench.ts [--sessions 5,15,30,100,300] [--workspaces 150] [--json] [--keep] [--baseline]
 *
 * For each session count and mode (idle, active) it measures (the script hosts the server in
 * its own process):
 * - start: `startHarness` until the server and runner are ready;
 * - session: `POST /sessions` until the session is idle, median and p95;
 * - memory: server `process.memoryUsage()` (rss, heapUsed, external) once sessions exist;
 * - runner: runner process-tree RSS/CPU (pid from the runner lock file; includes provider child
 *   processes, measured as the runner tree), child-process count;
 * - processor: server CPU time over 20 `GET /sessions` plus 20 `GET /sessions/:id`, as % of one core;
 * - app response: those requests' median and p95 ms, plus the first list right after start;
 * - snapshot: `GET /sessions` JSON payload bytes;
 * - storage sizes: DB + WAL (+shm) size, runner journal size;
 * - event-loop max lag during measurement.
 * - throughput: sessions requested/achieved, starts/min, active turns completed, turns/min,
 *   idle CPU/session, active CPU/session.
 *
 * Modes:
 * - idle: sessions are started and then retained idle.
 * - active: sessions are started, then kept actively turning (scripted Fake turns) during
 *   measurement.
 *
 * The storage part builds `--workspaces` workspaces of 40 files each in a temp home and times a
 * cold scan, a restart, a restart after one workspace changed and one invalidation, with the
 * longest event-loop pause during each scan.
 *
 * Not part of `pnpm test`: it starts real processes and takes minutes. CPU cores and total memory
 * are printed so the numbers are read in context; the data set is the same shape on every run
 * (same temp-home structure, same scripted Fake prompts). The server memory and CPU figures cover
 * the server (in this process) and not the runner, which runs as a child process and is reported
 * separately; one run is one sample on a shared machine: repeat it when comparing.
 */
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { SendMessageResponse, StartSessionResponse } from "@codeden/contracts";
import { readLiveRunnerLock } from "../src/runner/lock";
import { StorageMeter } from "../src/services/sessions/storage-meter";
import { type Harness, startHarness, waitUntil } from "../test/support/harness";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  return value && !value.startsWith("--") ? value : undefined;
};
const COUNTS = (option("sessions") ?? "5,15,30")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => {
    const n = Number(s);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid --sessions value: ${s}`);
    return n;
  });
if (COUNTS.length === 0) throw new Error("--sessions must include at least one positive integer");
const MODES_RAW = (option("modes") ?? "idle,active")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const MODES = MODES_RAW.filter((m): m is "idle" | "active" => m === "idle" || m === "active");
if (MODES.length !== MODES_RAW.length || MODES.length === 0) {
  throw new Error(`invalid --modes value: ${option("modes") ?? "idle,active"} (use idle,active)`);
}
const WORKSPACES = Number(option("workspaces") ?? 150);
if (!Number.isInteger(WORKSPACES) || WORKSPACES < 0)
  throw new Error(`invalid --workspaces value: ${option("workspaces") ?? "150"}`);
const FILES_PER_WORKSPACE = 40;
const ACTIVE_MEASURE_MS = Number(option("active-ms") ?? 5000);
if (!Number.isFinite(ACTIVE_MEASURE_MS) || ACTIVE_MEASURE_MS < 0)
  throw new Error(`invalid --active-ms value: ${option("active-ms") ?? "5000"}`);
// Harness wait floor is 90s on busy machines; keep at least that.
const ACTIVE_TURN_TIMEOUT_MS = Math.max(90_000, Number(option("turn-timeout-ms") ?? 90_000));

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
};
const p95 = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] as number;
};
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;
const mb = (bytes: number) => round(bytes / 1024 / 1024);

interface Timed {
  ms: number;
  maxLagMs: number;
}

function makeLagTracker(gapMs = 10) {
  let last = performance.now();
  let maxLag = 0;
  let enabled = false;
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = now - last - gapMs;
    if (enabled) maxLag = Math.max(maxLag, lag);
    last = now;
  }, gapMs);
  return {
    start() {
      last = performance.now();
      maxLag = 0;
      enabled = true;
    },
    stop() {
      enabled = false;
    },
    read() {
      return Math.max(0, round(maxLag));
    },
    dispose() {
      clearInterval(timer);
    },
  };
}

/** Run `work`, timing it and the longest pause a 10 ms heartbeat saw meanwhile. */
async function timed(work: () => Promise<unknown>): Promise<Timed> {
  const tracker = makeLagTracker(10);
  tracker.start();
  const start = performance.now();
  await work();
  const ms = performance.now() - start;
  const maxLagMs = tracker.read();
  tracker.dispose();
  return { ms, maxLagMs };
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function dbSize(dataDir: string): number {
  const db = join(dataDir, "codeden.db");
  return fileSize(db) + fileSize(`${db}-wal`) + fileSize(`${db}-shm`);
}

function journalSize(runnerDir: string): number {
  return fileSize(join(runnerDir, "journal.jsonl"));
}

interface ProcSample {
  pid: number;
  ppid: number;
  rssBytes: number;
  cpuMs: number;
  name: string;
}

function execText(file: string, args: string[], timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => resolve(err && !stdout ? "" : String(stdout)),
    );
  });
}

function parseWindowsProcesses(output: string): ProcSample[] {
  const out: ProcSample[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!m) continue;
    let name = "";
    try {
      name = Buffer.from(m[6] as string, "base64").toString("utf8");
    } catch {
      name = m[6] as string;
    }
    const kernel100ns = Number(m[4]);
    const user100ns = Number(m[5]);
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssBytes: Number(m[3]),
      cpuMs: (kernel100ns + user100ns) / 10000,
      name,
    });
  }
  return out;
}

function parseUnixProcesses(output: string): ProcSample[] {
  const out: ProcSample[] = [];
  for (const line of output.split(/\r?\n/)) {
    // pid ppid rssKB cpuSec name...
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([0-9.]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssBytes: Number(m[3]) * 1024,
      cpuMs: Number(m[4]) * 1000,
      name: (m[5] as string).trim(),
    });
  }
  return out;
}

function windowsPowerShell(): string {
  if (process.platform !== "win32") return "powershell";
  const candidates = ["pwsh.exe", "pwsh", "powershell.exe", "powershell"];
  for (const name of candidates) {
    try {
      const r = execFileSync("where.exe", [name], {
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      });
      const first = String(r)
        .split(/\r?\n/)
        .find((l) => l.trim().length > 0);
      if (first) return first.trim();
    } catch {
      // try next
    }
  }
  return "pwsh";
}

async function sampleProcesses(): Promise<Map<number, ProcSample>> {
  if (process.platform === "win32") {
    const script =
      "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime | ForEach-Object { " +
      '"$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.KernelModeTime) $($_.UserModeTime) $([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$_.Name)))" }';
    const out = await execText(
      windowsPowerShell(),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      60_000,
    );
    return new Map(parseWindowsProcesses(out).map((p) => [p.pid, p]));
  }
  const out = await execText("ps", ["-A", "-o", "pid=,ppid=,rss=,times=,comm="], 30_000);
  return new Map(parseUnixProcesses(out).map((p) => [p.pid, p]));
}

function treePids(rootPid: number, table: Map<number, ProcSample>): number[] {
  const children = new Map<number, number[]>();
  for (const p of table.values()) {
    if (p.pid === p.ppid) continue;
    children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid]);
  }
  const out: number[] = [rootPid];
  const seen = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length) {
    const pid = queue.shift() as number;
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child.pid);
      queue.push(child.pid);
    }
  }
  return out.filter((pid) => table.has(pid));
}

export interface ProcessTreeStats {
  rootPid: number | undefined;
  processCount: number;
  childProcessCount: number;
  rssBytes: number;
  cpuPercent: number;
  cpuSamples: number;
  sampleWindowMs: number;
  byName: Record<string, { count: number; rssBytes: number }>;
  note: string;
}

async function processTreeStats(rootPid: number | undefined): Promise<ProcessTreeStats> {
  if (!rootPid) {
    return {
      rootPid: undefined,
      processCount: 0,
      childProcessCount: 0,
      rssBytes: 0,
      cpuPercent: 0,
      cpuSamples: 0,
      sampleWindowMs: 0,
      byName: {},
      note: "runner lock pid missing",
    };
  }
  // Average over multiple samples across >=2s to reduce one-shot noise.
  const samples: Array<{ at: number; table: Map<number, ProcSample> }> = [];
  const sampleCount = 4;
  const intervalMs = 700;
  for (let i = 0; i < sampleCount; i++) {
    samples.push({ at: performance.now(), table: await sampleProcesses() });
    if (i < sampleCount - 1) await new Promise((r) => setTimeout(r, intervalMs));
  }
  const first = samples[0] as (typeof samples)[number];
  const last = samples[samples.length - 1] as (typeof samples)[number];
  const wallMs = last.at - first.at;
  const pids = treePids(rootPid, last.table.size ? last.table : first.table);
  let rssBytes = 0;
  let cpuDeltaMs = 0;
  const byName: Record<string, { count: number; rssBytes: number }> = {};
  for (const pid of pids) {
    const now = last.table.get(pid) ?? first.table.get(pid);
    if (!now) continue;
    rssBytes += now.rssBytes;
    const before = first.table.get(pid);
    if (before) cpuDeltaMs += Math.max(0, now.cpuMs - before.cpuMs);
    const key = (now.name || "unknown").toLowerCase();
    const entry = byName[key] ?? { count: 0, rssBytes: 0 };
    entry.count += 1;
    entry.rssBytes += now.rssBytes;
    byName[key] = entry;
  }
  // % of one core.
  const cpuPercent = wallMs > 0 ? (cpuDeltaMs / wallMs) * 100 : 0;
  return {
    rootPid,
    processCount: pids.length,
    childProcessCount: Math.max(0, pids.length - 1),
    rssBytes,
    cpuPercent: round(cpuPercent),
    cpuSamples: samples.length,
    sampleWindowMs: round(wallMs),
    byName,
    note:
      process.platform === "win32"
        ? `CPU averaged over ${samples.length} samples (${round(wallMs)}ms) from Win32_Process kernel+user times`
        : `CPU averaged over ${samples.length} samples (${round(wallMs)}ms) from ps times`,
  };
}

type Mode = "idle" | "active";

interface SessionResult {
  sessions: number;
  mode: Mode;
  requestedSessions: number;
  achievedSessions: number;
  startMs: number;
  firstListMs: number;
  sessionMs: { median: number; p95: number };
  startsPerMin: number;
  serverMemory: { rss: number; heapUsed: number; external: number };
  memory: { rss: number; heapUsed: number; external: number }; // alias
  serverCpuPercent: number;
  cpuPercent: number; // alias
  idleCpuPerSessionPct: number | null;
  activeCpuPerSessionPct: number | null;
  turnsCompleted: number;
  turnFailures: number;
  turnsPerMin: number | null;
  loopFailures: string[];
  achievedActive: boolean;
  listMs: { median: number; p95: number };
  detailMs: { median: number; p95: number };
  snapshotBytes: number;
  storageMs: { first: number; repeat: number };
  dbBytes: number;
  journalBytes: number;
  maxLagMs: number;
  maxLagWindow: "measurement";
  runner: {
    rootPid: number | undefined;
    processCount: number;
    childProcessCount: number;
    rssMb: number;
    cpuPercent: number;
    cpuSamples: number;
    sampleWindowMs: number;
    byName: Record<string, { count: number; rssMb: number }>;
    note: string;
  };
  invalid: boolean;
  invalidReason?: string;
}

async function waitIdle(h: Harness, id: string, timeoutMs = ACTIVE_TURN_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + Math.max(90_000, timeoutMs);
  for (;;) {
    const status = (await h.detail(id)).session.status;
    if (status === "idle") return;
    if (status === "error" || status === "cancelled") throw new Error(`session ${id} ${status}`);
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${id} after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function sendTurn(h: Harness, id: string): Promise<void> {
  const res = await h.api("POST", `/sessions/${id}/messages`, { input: { text: "bench ping" } });
  if (res.status >= 400) throw new Error(`send failed: ${res.status} ${JSON.stringify(res.body)}`);
  SendMessageResponse.parse(res.body);
  await waitIdle(h, id);
}

async function runSessions(count: number, mode: Mode): Promise<SessionResult> {
  const start = performance.now();
  const h: Harness = await startHarness();
  const startMs = performance.now() - start;
  const lag = makeLagTracker(10);
  const stopLoops = { stop: false };
  const loops: Promise<void>[] = [];
  const loopFailures: string[] = [];
  let turnsCompleted = 0;
  let turnFailures = 0;
  try {
    const firstList = await timed(() => h.api("GET", "/sessions"));
    const ids: string[] = [];
    const sessionMs: number[] = [];
    const startWall0 = performance.now();
    for (let i = 0; i < count; i++) {
      const t = performance.now();
      const res = await h.api("POST", "/sessions", {
        projectId: h.projectId,
        provider: "fake",
        purpose: `Bench ${mode} ${i}`,
        input: { text: "hello" },
      });
      const started = StartSessionResponse.parse(res.body);
      if (started.status !== "started") throw new Error(`not started: ${started.status}`);
      await waitUntil(
        async () =>
          (await h.detail(started.sessionId)).session.status === "idle" ? true : undefined,
        Math.max(180_000, ACTIVE_TURN_TIMEOUT_MS),
      );
      sessionMs.push(performance.now() - t);
      ids.push(started.sessionId);
      if (i % 25 === 0 || i === count - 1) {
        console.error(`  ${mode} ${i + 1}/${count} sessions started`);
      }
    }
    const startWallMs = performance.now() - startWall0;
    const startsPerMin = startWallMs > 0 ? (ids.length / startWallMs) * 60_000 : 0;

    // Measurement window starts here (excludes harness start and session creation/startup).
    lag.start();
    let activeWindowMs = 0;
    if (mode === "active") {
      const activeStart = performance.now();
      for (const id of ids) {
        loops.push(
          (async () => {
            while (!stopLoops.stop) {
              try {
                await sendTurn(h, id);
                turnsCompleted += 1;
              } catch (err) {
                turnFailures += 1;
                const msg = err instanceof Error ? err.message : String(err);
                loopFailures.push(`${id}: ${msg}`);
                if (!stopLoops.stop) {
                  // back off briefly, then keep trying unless stopped
                  await new Promise((r) => setTimeout(r, 250));
                }
              }
            }
          })(),
        );
      }
      // Let activity ramp up.
      await new Promise((r) => setTimeout(r, Math.min(2000, ACTIVE_MEASURE_MS)));
      activeWindowMs = performance.now() - activeStart;
    }

    // Measure snapshot payload size.
    const listRes = await h.api("GET", "/sessions");
    const snapshotBytes = Buffer.byteLength(JSON.stringify(listRes.body), "utf8");
    const storageMs = { first: 0, repeat: 0 };
    {
      let t = performance.now();
      await h.api("GET", "/execution/storage");
      storageMs.first = round(performance.now() - t);
      t = performance.now();
      await h.api("GET", "/execution/storage");
      storageMs.repeat = round(performance.now() - t);
    }

    const usage = process.memoryUsage();
    const listMs: number[] = [];
    const detailMs: number[] = [];
    const cpu0 = process.cpuUsage();
    const wall0 = performance.now();
    const sampleN = Math.min(20, ids.length);
    for (let i = 0; i < sampleN; i++) {
      let t = performance.now();
      await h.api("GET", "/sessions");
      listMs.push(performance.now() - t);
      t = performance.now();
      await h.api("GET", `/sessions/${ids[i % ids.length]}`);
      detailMs.push(performance.now() - t);
    }
    if (mode === "active") {
      await new Promise((r) => setTimeout(r, ACTIVE_MEASURE_MS));
      activeWindowMs = (activeWindowMs || 0) + ACTIVE_MEASURE_MS;
    }
    const wall = performance.now() - wall0;
    const cpu = process.cpuUsage(cpu0);
    lag.stop();

    const lock = readLiveRunnerLock(h.server.paths.runnerLock);
    const runner = await processTreeStats(lock?.pid);

    const dataDir = join(h.home, "data");
    const runnerDir = h.server.paths.runnerDir;
    const dbBytes = dbSize(dataDir);
    const journalBytesValue = journalSize(runnerDir);

    // Stop active loops and drain.
    stopLoops.stop = true;
    if (loops.length) {
      const settled = await Promise.allSettled(loops);
      for (const s of settled) {
        if (s.status === "rejected") {
          loopFailures.push(
            `loop rejected: ${s.reason instanceof Error ? s.reason.message : String(s.reason)}`,
          );
        }
      }
      await Promise.allSettled(
        ids.map((id) =>
          waitUntil(
            async () => ((await h.detail(id)).session.status === "idle" ? true : undefined),
            90_000,
          ).catch((err) => {
            loopFailures.push(`drain ${id}: ${err instanceof Error ? err.message : String(err)}`);
          }),
        ),
      );
    }

    const byNameMb: Record<string, { count: number; rssMb: number }> = {};
    for (const [name, v] of Object.entries(runner.byName)) {
      byNameMb[name] = { count: v.count, rssMb: mb(v.rssBytes) };
    }

    const achievedSessions = ids.length;
    const serverCpuPercent = round(((cpu.user + cpu.system) / 1000 / wall) * 100);
    const turnsPerMin =
      mode === "active" && activeWindowMs > 0 ? (turnsCompleted / activeWindowMs) * 60_000 : null;
    const achievedActive = mode !== "active" || (turnsCompleted > 0 && loopFailures.length === 0);
    const invalid = achievedSessions < count || (mode === "active" && !achievedActive);
    const invalidReason = invalid
      ? [
          achievedSessions < count ? `achieved ${achievedSessions}/${count} sessions` : null,
          mode === "active" && turnsCompleted === 0 ? "no completed turns" : null,
          loopFailures.length > 0 ? `${loopFailures.length} loop failures` : null,
        ]
          .filter(Boolean)
          .join("; ")
      : undefined;

    const result: SessionResult = {
      sessions: count,
      mode,
      requestedSessions: count,
      achievedSessions,
      startMs: round(startMs),
      firstListMs: round(firstList.ms),
      sessionMs: { median: round(median(sessionMs)), p95: round(p95(sessionMs)) },
      startsPerMin: round(startsPerMin),
      serverMemory: {
        rss: mb(usage.rss),
        heapUsed: mb(usage.heapUsed),
        external: mb(usage.external),
      },
      memory: { rss: mb(usage.rss), heapUsed: mb(usage.heapUsed), external: mb(usage.external) },
      serverCpuPercent,
      cpuPercent: serverCpuPercent,
      idleCpuPerSessionPct:
        mode === "idle" && achievedSessions > 0
          ? round(serverCpuPercent / achievedSessions, 3)
          : null,
      activeCpuPerSessionPct:
        mode === "active" && achievedSessions > 0
          ? round(serverCpuPercent / achievedSessions, 3)
          : null,
      turnsCompleted,
      turnFailures,
      turnsPerMin: turnsPerMin == null ? null : round(turnsPerMin),
      loopFailures,
      achievedActive,
      listMs: { median: round(median(listMs)), p95: round(p95(listMs)) },
      detailMs: { median: round(median(detailMs)), p95: round(p95(detailMs)) },
      snapshotBytes,
      storageMs,
      dbBytes,
      journalBytes: journalBytesValue,
      maxLagMs: lag.read(),
      maxLagWindow: "measurement",
      runner: {
        rootPid: runner.rootPid,
        processCount: runner.processCount,
        childProcessCount: runner.childProcessCount,
        rssMb: mb(runner.rssBytes),
        cpuPercent: runner.cpuPercent,
        cpuSamples: runner.cpuSamples,
        sampleWindowMs: runner.sampleWindowMs,
        byName: byNameMb,
        note: runner.note,
      },
      invalid,
      ...(invalidReason ? { invalidReason } : {}),
    };

    if (result.invalid) {
      console.error(`  RESULT INVALID: ${result.invalidReason}`);
    }
    return result;
  } finally {
    lag.dispose();
    stopLoops.stop = true;
    if (flag("keep")) {
      await h.server.close({ stopRunner: true });
      console.log(`kept ${h.home}`);
    } else await h.close();
  }
}

interface StorageResult {
  workspaces: number;
  files: number;
  bytes: { cold: number; restart: number; changed: number };
  cold: Timed;
  restart: Timed;
  changed: Timed;
  invalidate: Timed;
}

async function runStorage(): Promise<StorageResult | null> {
  if (WORKSPACES <= 0) return null;
  const home = mkdtempSync(join(os.tmpdir(), "codeden-perf-storage-"));
  try {
    let files = 0;
    for (let w = 0; w < WORKSPACES; w++) {
      const root = join(home, "wt", "project", `ws-${w}`);
      for (let d = 0; d < 4; d++) {
        const dir = join(root, "src", `mod-${d}`);
        mkdirSync(dir, { recursive: true });
        for (let f = 0; f < FILES_PER_WORKSPACE / 4; f++) {
          writeFileSync(join(dir, `file-${f}.ts`), "x".repeat(1024));
          files++;
        }
      }
    }
    let coldBytes = 0;
    let restartBytes = 0;
    let changedBytes = 0;
    const cold = await timed(async () => {
      coldBytes = await new StorageMeter(home).refresh();
    });
    const restart = await timed(async () => {
      restartBytes = await new StorageMeter(home).refresh();
    });
    if (restartBytes !== coldBytes)
      throw new Error(`restart reported ${restartBytes} bytes, expected ${coldBytes}`);
    const added = "x".repeat(2048);
    writeFileSync(join(home, "wt", "project", "ws-0", "src", "mod-0", "new.ts"), added);
    const changed = await timed(async () => {
      changedBytes = await new StorageMeter(home).refresh();
    });
    if (changedBytes !== coldBytes + added.length)
      throw new Error(
        `restart after a change reported ${changedBytes} bytes, expected ${coldBytes + added.length}`,
      );
    const meter = new StorageMeter(home);
    await meter.refresh();
    meter.invalidate(join(home, "wt", "project", "ws-1"));
    const invalidate = await timed(() => meter.refresh());
    return {
      workspaces: WORKSPACES,
      files,
      bytes: { cold: coldBytes, restart: restartBytes, changed: changedBytes },
      cold,
      restart,
      changed,
      invalidate,
    };
  } finally {
    if (flag("keep")) console.log(`kept ${home}`);
    else rmSync(home, { recursive: true, force: true });
  }
}

function formatRow(r: SessionResult): string {
  return [
    String(`${r.achievedSessions}/${r.requestedSessions}`).padEnd(9),
    r.mode.padEnd(7),
    `${r.startMs} ms`.padEnd(10),
    `${r.firstListMs} ms`.padEnd(11),
    `${r.sessionMs.median}/${r.sessionMs.p95} ms`.padEnd(17),
    `${r.serverMemory.rss} MB`.padEnd(9),
    `${r.serverMemory.heapUsed} MB`.padEnd(9),
    `${r.serverMemory.external} MB`.padEnd(9),
    `${r.runner.rssMb} MB`.padEnd(10),
    `${r.runner.cpuPercent} %`.padEnd(8),
    String(r.runner.childProcessCount).padEnd(6),
    `${r.listMs.median}/${r.listMs.p95} ms`.padEnd(14),
    `${r.detailMs.median}/${r.detailMs.p95} ms`.padEnd(14),
    `${r.snapshotBytes}`.padEnd(10),
    `${r.storageMs.first}/${r.storageMs.repeat}`.padEnd(12),
    `${mb(r.dbBytes)} MB`.padEnd(9),
    `${mb(r.journalBytes)} MB`.padEnd(10),
    `${r.maxLagMs} ms`.padEnd(10),
    `${r.turnsCompleted}/${r.turnFailures}`,
  ].join("  ");
}

function printTable(
  machine: Record<string, unknown>,
  results: SessionResult[],
  storage: StorageResult | null,
) {
  console.log(
    `machine: ${machine.cores} logical cores, ${round((machine.memoryBytes as number) / 1024 ** 3)} GB, ${machine.platform}/${machine.arch}, node ${machine.node}`,
  );
  console.log("");
  console.log(
    "ach/req    mode     start      first list  session p50/p95   srv rss   srv heap  srv ext   run rss    run cpu  kids   list p50/p95   detail p50/p95  snapshot   storage ms   db        journal    max lag    turns ok/fail",
  );
  for (const r of results) console.log(formatRow(r));
  if (storage) {
    console.log("");
    console.log(`storage: ${storage.workspaces} workspaces, ${storage.files} files`);
    console.log(
      `  bytes: cold ${storage.bytes.cold}, restart ${storage.bytes.restart}, changed ${storage.bytes.changed}`,
    );
    const line = (label: string, t: Timed) =>
      console.log(
        `  ${label.padEnd(22)} ${`${round(t.ms)} ms`.padEnd(10)} max event-loop lag ${round(t.maxLagMs)} ms`,
      );
    line("cold scan", storage.cold);
    line("restart", storage.restart);
    line("restart after change", storage.changed);
    line("invalidate one", storage.invalidate);
  }
}

function topBottlenecks(r: SessionResult): string[] {
  const lines: string[] = [];
  lines.push(
    `memory (RSS): runner tree ${r.runner.rssMb} MB vs server ${r.serverMemory.rss} MB (heap ${r.serverMemory.heapUsed} MB, external ${r.serverMemory.external} MB)`,
  );
  lines.push(
    `CPU: runner ${r.runner.cpuPercent}% of one core (${r.runner.cpuSamples} samples/${r.runner.sampleWindowMs}ms window), server ${r.serverCpuPercent}% of one core during list/detail probes`,
  );
  lines.push(
    `latency/snapshot: list p50/p95 ${r.listMs.median}/${r.listMs.p95} ms, detail p50/p95 ${r.detailMs.median}/${r.detailMs.p95} ms, snapshot ${r.snapshotBytes} bytes (${mb(r.snapshotBytes)} MB)`,
  );
  lines.push(`storage: db+wal ${mb(r.dbBytes)} MB, runner journal ${mb(r.journalBytes)} MB`);
  lines.push(`event loop: max lag ${r.maxLagMs} ms (${r.maxLagWindow} window only)`);
  return lines;
}

function baselineMarkdown(
  machine: Record<string, unknown>,
  results: SessionResult[],
  commit: string,
  loadNote: string,
): string {
  const date = new Date().toISOString().slice(0, 10);
  const lines: string[] = [];
  const counts = [...new Set(results.map((r) => r.sessions))].join(",");
  lines.push(`# Perf baseline`);
  lines.push(``);
  lines.push(
    `Measured by \`node --import tsx apps/server/scripts/perf-bench.ts --sessions ${counts} --baseline\`.`,
  );
  lines.push(
    `Not part of \`pnpm test\`. Repeat on the same class of machine when comparing; one run is one sample. The data set is the same shape each run (same temp-home structure, same scripted Fake prompts).`,
  );
  lines.push(``);
  lines.push(`- Date: ${date}`);
  lines.push(`- Commit: ${commit}`);
  lines.push(
    `- Machine: ${machine.cores} logical cores, ${round((machine.memoryBytes as number) / 1024 ** 3)} GB RAM, ${machine.platform}/${machine.arch}, node ${machine.node}`,
  );
  lines.push(`- Load: ${loadNote}`);
  lines.push(`- Provider: Fake (scripted), real server + real runner in separate process`);
  lines.push(
    `- Modes: \`idle\` = sessions started then retained idle; \`active\` = sessions kept turning with scripted messages (send/wait-idle/repeat loops)`,
  );
  lines.push(``);
  lines.push(`## Results`);
  lines.push(``);
  lines.push(
    `| sessions req | mode | achieved | start ms | first list ms | session p50/p95 ms | starts/min | server rss MB | server heap MB | server external MB | runner tree rss MB | runner cpu % (1 core) | runner children | list p50/p95 ms | detail p50/p95 ms | snapshot bytes | storage 1st/2nd ms | db+wal MB | journal MB | max loop lag ms | turns ok | turns fail | turns/min | idle cpu/sess % | active cpu/sess % | invalid |`,
  );
  lines.push(
    `|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`,
  );
  for (const r of results) {
    lines.push(
      `| ${r.requestedSessions} | ${r.mode} | ${r.achievedSessions} | ${r.startMs} | ${r.firstListMs} | ${r.sessionMs.median}/${r.sessionMs.p95} | ${r.startsPerMin} | ${r.serverMemory.rss} | ${r.serverMemory.heapUsed} | ${r.serverMemory.external} | ${r.runner.rssMb} | ${r.runner.cpuPercent} | ${r.runner.childProcessCount} | ${r.listMs.median}/${r.listMs.p95} | ${r.detailMs.median}/${r.detailMs.p95} | ${r.snapshotBytes} | ${r.storageMs.first}/${r.storageMs.repeat} | ${mb(r.dbBytes)} | ${mb(r.journalBytes)} | ${r.maxLagMs} | ${r.turnsCompleted} | ${r.turnFailures} | ${r.turnsPerMin ?? ""} | ${r.idleCpuPerSessionPct ?? ""} | ${r.activeCpuPerSessionPct ?? ""} | ${r.invalid ? `yes: ${r.invalidReason ?? ""}` : "no"} |`,
    );
  }
  lines.push(``);
  lines.push(`## Notes`);
  lines.push(``);
  lines.push(
    `- Server memory/CPU are measured in the bench process (the process hosting the server). Runner memory/CPU are measured from the runner process tree (lock-file pid) and include provider child processes; the Fake provider runs in-process so provider children are expected to be 0.`,
  );
  lines.push(
    `- \`snapshot bytes\` is the JSON payload size of \`GET /sessions\` after sessions exist.`,
  );
  lines.push(
    `- \`db+wal MB\` is \`codeden.db + codeden.db-wal + codeden.db-shm\` in the bench home.`,
  );
  lines.push(`- \`journal MB\` is \`runner/journal.jsonl\`.`);
  lines.push(
    `- Event-loop lag is sampled every 10ms during the measurement window only (not harness start/session creation); max lag is the worst observed pause in that window.`,
  );
  lines.push(
    `- Runner CPU is averaged over multiple samples (>=2s window) to reduce one-shot noise. Server CPU% is over the 20 list + 20 detail probe window.`,
  );
  lines.push(
    `- Throughput: \`turns ok/fail\` counts completed/failed scripted turns in active mode; \`turns/min\` is over the active measurement window. Loop failures are reported and invalidate the row.`,
  );
  lines.push(
    `- If a row is invalid (achieved < requested, or active mode had no completed turns / loop failures), treat its numbers as partial and re-run.`,
  );
  lines.push(``);

  const maxCount = Math.max(...results.map((r) => r.sessions));
  const idle = results.find((r) => r.sessions === maxCount && r.mode === "idle");
  const active = results.find((r) => r.sessions === maxCount && r.mode === "active");
  lines.push(`## ${maxCount}-session read (${date})`);
  lines.push(``);
  if (idle) {
    lines.push(
      `Top bottleneck candidates at ${maxCount} idle sessions (reported per dimension; not compared across unlike units):`,
    );
    for (const b of topBottlenecks(idle)) lines.push(`- ${b}`);
    lines.push(
      `- Achieved: ${idle.achievedSessions}/${idle.requestedSessions} sessions. Starts/min: ${idle.startsPerMin}. Server CPU/session: ${idle.idleCpuPerSessionPct ?? "n/a"}%.`,
    );
    if (active) {
      lines.push(
        `- Active turning (same count): achieved ${active.achievedSessions}/${active.requestedSessions}, turns ok/fail ${active.turnsCompleted}/${active.turnFailures}, turns/min ${active.turnsPerMin ?? "n/a"}, server CPU ${active.serverCpuPercent}% (${active.activeCpuPerSessionPct ?? "n/a"}%/session), runner RSS ${active.runner.rssMb} MB, list p50/p95 ${active.listMs.median}/${active.listMs.p95} ms, max loop lag ${active.maxLagMs} ms (idle max lag ${idle.maxLagMs} ms).`,
      );
    }
    lines.push(
      `- Implication for #3 (Automatic turn-limit defaults): size the default from measured server+runner RSS/CPU at the target count, not server-only 30-session numbers. On this run, ${maxCount} idle sessions used ~${round(idle.serverMemory.rss + idle.runner.rssMb)} MB combined (server+runner tree, Fake provider in-process) with server CPU ${idle.serverCpuPercent}% and runner CPU ${idle.runner.cpuPercent}%. Real providers add child-process memory/CPU per session, so Automatic defaults should reserve headroom above this baseline and scale down on smaller machines.`,
    );
    lines.push(
      `- Implication for idle-suspend: idle-retained sessions still hold server heap (${idle.serverMemory.heapUsed} MB at ${maxCount}) and runner tree RSS (${idle.runner.rssMb} MB). Suspending idle sessions should target releasing runner/provider process memory and reducing retained session state; snapshot/DB sizes (${mb(idle.snapshotBytes)} MB / ${mb(idle.dbBytes)} MB) show list/query cost also grows with retained session count.`,
    );
  } else {
    lines.push(`- No idle row for ${maxCount} sessions; see table above.`);
  }
  lines.push(``);
  return lines.join("\n");
}

function gitShortSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function repoRoot(): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  } catch {
    return process.cwd();
  }
}

const machine = {
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  cores: os.cpus().length,
  memoryBytes: os.totalmem(),
};

const results: SessionResult[] = [];
for (const count of COUNTS) {
  for (const mode of MODES) {
    console.error(`\n== sessions ${count} (${mode}) ==`);
    results.push(await runSessions(count, mode));
  }
}
const storage = await runStorage();

if (flag("json")) {
  console.log(JSON.stringify({ machine, sessions: results, storage }, null, 2));
} else {
  printTable(machine, results, storage);
}

if (flag("baseline")) {
  const commit = gitShortSha();
  const loadNote =
    option("load-note") ??
    `${machine.cores} logical cores visible; record physical/logical cores and concurrent load when capturing the canonical baseline.`;
  const out = baselineMarkdown(machine, results, commit, loadNote);
  const target = join(repoRoot(), "docs", "perf-baseline.md");
  writeFileSync(target, out);
  console.error(`\nwrote ${target}`);
}

const invalid = results.filter((r) => r.invalid);
if (invalid.length > 0) {
  console.error(
    `\nBENCH INVALID: ${invalid.map((r) => `${r.sessions}/${r.mode}:${r.invalidReason ?? "invalid"}`).join(", ")}`,
  );
  process.exit(2);
}
