/**
 * Performance at scale, on one machine: a real server and runner (Fake provider) with 5, 15 or
 * 30 sessions, and a home with many workspaces for the storage meter.
 *
 *   node --import tsx apps/server/scripts/perf-bench.ts [--sessions 5,15,30] [--workspaces 150] [--json] [--keep]
 *
 * For each session count it measures (the script hosts the server in its own process):
 * - start: `startHarness` until the server and runner are ready (temp home, project and git repo included);
 * - session: `POST /sessions` until the session is idle, median and p95;
 * - memory: `process.memoryUsage()` (rss, heapUsed, external) once the sessions exist;
 * - processor: CPU time over 20 `GET /sessions` plus 20 `GET /sessions/:id`, as % of one core;
 * - app response: those requests' median and p95 ms, plus the first list right after start.
 *
 * The storage part builds `--workspaces` workspaces of 40 files each in a temp home and times a
 * cold scan, a restart (a new meter on the same home), a restart after one workspace changed and
 * one invalidation, with the longest event-loop pause during each scan. These are the numbers the
 * issue's "measure first, drop what doesn't help" rule is applied with.
 *
 * Not part of `pnpm test`: it starts real processes and takes minutes. CPU cores and total memory
 * are printed so the numbers are read in context; the data set is the same on every run. The
 * memory and CPU figures cover the server (in this process) and not the runner, which runs as a
 * child process, and one run is one sample on a shared machine: repeat it when comparing.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { StartSessionResponse } from "@codeden/contracts";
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
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0);
const WORKSPACES = Number(option("workspaces") ?? 150);
const FILES_PER_WORKSPACE = 40;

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
/** Run `work`, timing it and the longest pause a 10 ms heartbeat saw meanwhile. */
async function timed(work: () => Promise<unknown>): Promise<Timed> {
  const gap = 10;
  let last = performance.now();
  let maxLag = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxLag = Math.max(maxLag, now - last - gap);
    last = now;
  }, gap);
  const start = performance.now();
  await work();
  const ms = performance.now() - start;
  clearInterval(timer);
  return { ms, maxLagMs: Math.max(0, maxLag) };
}

interface SessionResult {
  sessions: number;
  startMs: number;
  firstListMs: number;
  sessionMs: { median: number; p95: number };
  memory: { rss: number; heapUsed: number; external: number };
  cpuPercent: number;
  listMs: { median: number; p95: number };
  detailMs: { median: number; p95: number };
}

async function runSessions(count: number): Promise<SessionResult> {
  const start = performance.now();
  const h: Harness = await startHarness();
  const startMs = performance.now() - start;
  try {
    const firstList = await timed(() => h.api("GET", "/sessions"));
    const ids: string[] = [];
    const sessionMs: number[] = [];
    for (let i = 0; i < count; i++) {
      const t = performance.now();
      const res = await h.api("POST", "/sessions", {
        projectId: h.projectId,
        provider: "fake",
        purpose: `Bench ${i}`,
        input: { text: "hello" },
      });
      const started = StartSessionResponse.parse(res.body);
      if (started.status !== "started") throw new Error(`not started: ${started.status}`);
      await waitUntil(async () =>
        (await h.detail(started.sessionId)).session.status === "idle" ? true : undefined,
      );
      sessionMs.push(performance.now() - t);
      ids.push(started.sessionId);
    }
    const usage = process.memoryUsage();
    const listMs: number[] = [];
    const detailMs: number[] = [];
    const cpu0 = process.cpuUsage();
    const wall0 = performance.now();
    for (let i = 0; i < 20; i++) {
      let t = performance.now();
      await h.api("GET", "/sessions");
      listMs.push(performance.now() - t);
      t = performance.now();
      await h.api("GET", `/sessions/${ids[i % ids.length]}`);
      detailMs.push(performance.now() - t);
    }
    const wall = performance.now() - wall0;
    const cpu = process.cpuUsage(cpu0);
    return {
      sessions: count,
      startMs: round(startMs),
      firstListMs: round(firstList.ms),
      sessionMs: { median: round(median(sessionMs)), p95: round(p95(sessionMs)) },
      memory: { rss: mb(usage.rss), heapUsed: mb(usage.heapUsed), external: mb(usage.external) },
      cpuPercent: round(((cpu.user + cpu.system) / 1000 / wall) * 100),
      listMs: { median: round(median(listMs)), p95: round(p95(listMs)) },
      detailMs: { median: round(median(detailMs)), p95: round(p95(detailMs)) },
    };
  } finally {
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
    // A restart: a fresh meter, as the server has after a restart.
    const restart = await timed(async () => {
      restartBytes = await new StorageMeter(home).refresh();
    });
    if (restartBytes !== coldBytes)
      throw new Error(`restart reported ${restartBytes} bytes, expected ${coldBytes}`);
    // One workspace changed deep inside: a new file changes its directory's mtime, not the root's.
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

const machine = {
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  cores: os.cpus().length,
  memoryBytes: os.totalmem(),
};

const results: SessionResult[] = [];
for (const count of COUNTS) results.push(await runSessions(count));
const storage = await runStorage();

if (flag("json")) {
  console.log(JSON.stringify({ machine, sessions: results, storage }, null, 2));
} else {
  console.log(
    `machine: ${machine.cores} cores, ${round(machine.memoryBytes / 1024 ** 3)} GB, ${machine.platform}/${machine.arch}, node ${machine.node}`,
  );
  console.log("");
  console.log(
    "sessions  start      first list  session p50/p95   rss       heap      external  cpu      list p50/p95   detail p50/p95",
  );
  for (const r of results) {
    console.log(
      [
        String(r.sessions).padEnd(8),
        `${r.startMs} ms`.padEnd(10),
        `${r.firstListMs} ms`.padEnd(11),
        `${r.sessionMs.median}/${r.sessionMs.p95} ms`.padEnd(17),
        `${r.memory.rss} MB`.padEnd(9),
        `${r.memory.heapUsed} MB`.padEnd(9),
        `${r.memory.external} MB`.padEnd(9),
        `${r.cpuPercent} %`.padEnd(8),
        `${r.listMs.median}/${r.listMs.p95} ms`.padEnd(14),
        `${r.detailMs.median}/${r.detailMs.p95} ms`,
      ].join("  "),
    );
  }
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
