/**
 * Performance at scale: a real server and runner (Fake provider) with 5, 15 and 30 agent
 * sessions, measuring start time, memory, processor and API response on this machine.
 *
 *   node --import tsx apps/server/scripts/perf-bench.ts [--sessions 5,15,30] [--json] [--keep]
 *
 * Each count runs in its own process (and its own temp home) so its memory isn't the last
 * count's leftovers. The loaded data set is the same every run: one project and N sessions
 * that each finished a turn, so two runs on one machine compare. Not part of `pnpm test`:
 * it starts real processes and takes minutes.
 */
import { spawn } from "node:child_process";
import { availableParallelism, cpus, release, totalmem } from "node:os";
import { startHarness } from "../test/support/harness";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : (args[at + 1] as string);
};
const KEEP = flag("keep");
const JSON_OUT = flag("json");

interface Memory {
  rssBytes: number;
  heapUsedBytes: number;
  externalBytes: number;
}
interface Run {
  sessions: number;
  startMs: number;
  sessionStart: { median: number; p95: number };
  memory: Memory;
  baseline: Memory;
  cpuPercent: number;
  response: { median: number; p95: number; firstListMs: number };
  home?: string;
}

const memory = (): Memory => {
  const m = process.memoryUsage();
  return { rssBytes: m.rss, heapUsedBytes: m.heapUsed, externalBytes: m.external };
};
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (!sorted.length) return 0;
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};
const p95 = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
};
const timed = async <T>(fn: () => Promise<T>): Promise<[T, number]> => {
  const start = performance.now();
  const value = await fn();
  return [value, performance.now() - start];
};

/** One session count in its own process, printed as one `PERF` line for the parent. */
async function worker(sessions: number): Promise<Run> {
  const baseline = memory();
  const harness = await startHarness();
  let result: Run;
  try {
    const ids: string[] = [];
    const starts: number[] = [];
    for (let i = 0; i < sessions; i++) {
      const [id, ms] = await timed(() => harness.startFakeSession(`bench ${i}`));
      ids.push(id);
      starts.push(ms);
    }
    const afterSessions = memory();
    const [, firstListMs] = await timed(() => harness.api("GET", "/sessions"));

    const responses: number[] = [];
    const cpuBefore = process.cpuUsage();
    const wallBefore = performance.now();
    for (let i = 0; i < 20; i++) {
      const [, listMs] = await timed(() => harness.api("GET", "/sessions"));
      responses.push(listMs);
      const [, detailMs] = await timed(() =>
        harness.api("GET", `/sessions/${ids[i % ids.length]}`),
      );
      responses.push(detailMs);
    }
    const cpu = process.cpuUsage(cpuBefore);
    const wall = performance.now() - wallBefore;

    result = {
      sessions,
      startMs: harness.startupMs,
      sessionStart: { median: median(starts), p95: p95(starts) },
      memory: afterSessions,
      baseline,
      // cpuUsage is microseconds and wall is milliseconds: ms of CPU per ms of wall is % of a core.
      cpuPercent: ((cpu.user + cpu.system) / 1000 / wall) * 100,
      response: { median: median(responses), p95: p95(responses), firstListMs },
      ...(KEEP ? { home: harness.home } : {}),
    };
  } finally {
    if (KEEP) await harness.server.close({ stopRunner: true });
    else await harness.close();
  }
  return result;
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;
const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

function table(runs: Run[]) {
  console.log(
    `${availableParallelism()} cores (${cpus().length} logical) · ${(totalmem() / 1024 ** 3).toFixed(1)} GiB memory · ${process.platform} ${release()} · node ${process.version}`,
  );
  console.log(
    "sessions  start     session start (med/p95)  rss       heap      external  cpu     response (med/p95)  first list",
  );
  for (const r of runs)
    console.log(
      [
        String(r.sessions).padEnd(9),
        secs(r.startMs).padEnd(9),
        `${secs(r.sessionStart.median)} / ${secs(r.sessionStart.p95)}`.padEnd(25),
        mb(r.memory.rssBytes).padEnd(9),
        mb(r.memory.heapUsedBytes).padEnd(9),
        mb(r.memory.externalBytes).padEnd(9),
        `${r.cpuPercent.toFixed(0)}%`.padEnd(7),
        `${r.response.median.toFixed(1)} / ${r.response.p95.toFixed(1)} ms`.padEnd(19),
        `${r.response.firstListMs.toFixed(1)} ms`,
      ].join(" "),
    );
  for (const r of runs) if (r.home) console.log(`kept ${r.home}`);
}

/** The parent: one isolated process per session count, then one table or one JSON object. */
async function main() {
  if (flag("worker")) {
    const sessions = Number(option("worker", "0"));
    const run = await worker(sessions);
    console.log(`PERF ${JSON.stringify(run)}`);
    return;
  }
  const sessions = option("sessions", "5,15,30")
    .split(",")
    .map((n) => Number(n.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const runs: Run[] = [];
  for (const n of sessions) runs.push(await child(n));
  if (JSON_OUT) {
    console.log(
      JSON.stringify(
        {
          machine: {
            platform: process.platform,
            release: release(),
            cores: availableParallelism(),
            logicalCpus: cpus().length,
            totalMemoryBytes: totalmem(),
            node: process.version,
          },
          runs,
        },
        null,
        2,
      ),
    );
  } else table(runs);
}

function child(sessions: number): Promise<Run> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        import.meta.filename,
        "--worker",
        String(sessions),
        ...(KEEP ? ["--keep"] : []),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    proc.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) return reject(new Error(`benchmark for ${sessions} sessions exited ${code}`));
      const line = out.split(/\r?\n/).find((l) => l.startsWith("PERF "));
      if (!line) return reject(new Error(`benchmark for ${sessions} sessions printed no result`));
      resolve(JSON.parse(line.slice(5)) as Run);
    });
  });
}

await main();
