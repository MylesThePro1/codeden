/**
 * Start-under-load bench for #114 (follow-up to PR #127's audit): 30 starts launched
 * CONCURRENTLY, with an explicit start-timeout failure count.
 *
 *   node --import tsx apps/server/scripts/perf-start-load.ts [--sessions 30]
 *     [--fake-sessions 36] [--serve-delay-ms 2500] [--slow-serve-delay-ms 21000] [--slow-sessions 30]
 *     [--parallel-starts 3] [--skip-fake] [--skip-serve] [--skip-slow] [--json] [--out file]
 *
 * Arms:
 * - fake: a real server + runner (Fake provider) via `startHarness`; all `--fake-sessions` POSTs
 *   are in flight at once, each timed POST -> idle. This exercises the server's per-runner
 *   start slots (the single limiter) under a genuine burst. More starts than the admission
 *   limit (36 by default) so the 31st+ starts' wait for a slot and their end-to-end latency
 *   (which includes that wait) are reported: that is the user-visible "stuck on Starting".
 * - serve: `--sessions` concurrent `OpenCodeServer.start` calls against the delayed-ready
 *   fake `opencode serve` stub (`packages/providers/test/fixtures/fake-opencode`, the same
 *   stub as `opencode-slow-start.test.ts`), URL line held back `--serve-delay-ms`. This
 *   exercises the serve-ready wait itself, which the Fake arm never touches.
 * - slow-serve: the same with `--slow-serve-delay-ms` (default 21s, past the old fixed 20s
 *   first wall), proving a merely-slow ready is not failed.
 *
 * Exits non-zero when any arm records a failure. Overlap note: PR #142 (#97) rewrites
 * `perf-bench.ts` for 100-300 session scaling; this script is deliberately separate so the
 * two land without colliding — dedupe on rebase by keeping one concurrent-start arm.
 *
 * Caveats (also emitted in the JSON): one sample on a shared machine; box CPU is sampled
 * from `os.cpus()` over each arm, per-child CPU/RSS of provider processes is not attributed;
 * the fake arm's provider is in-process, so its per-start cost understates a real provider
 * process; `--parallel-starts` pins the admission limit (default 3, the 6-core default
 * `min(4, cores/2)`) whatever the host has.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SendMessageResponse, SOURCE_VERSION, StartSessionResponse } from "@codeden/contracts";
import { OpenCodeServer } from "@codeden/providers";
import { startHarness } from "../test/support/harness";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  return value && !value.startsWith("--") ? value : undefined;
};
const SESSIONS = Number(option("sessions") ?? 30);
// More fake starts than the admission limit so the 31st+ queue tail is measured (#114 follow-up).
const FAKE_SESSIONS = Number(option("fake-sessions") ?? Math.max(36, SESSIONS + 6));
const SLOW_SESSIONS = Number(option("slow-sessions") ?? 30);
const SERVE_DELAY_MS = Number(option("serve-delay-ms") ?? 2500);
const SLOW_SERVE_DELAY_MS = Number(option("slow-serve-delay-ms") ?? 21_000);
const PARALLEL_STARTS = Number(option("parallel-starts") ?? 3);
// A stuck-start detector, not the queue's own budget: one wave (a slot's worth) gets up to a
// minute before a start still not idle is called stuck, so a long legitimate queue is measured
// as queue wait instead of counted as failure.
const START_DEADLINE_MS = Number(
  option("start-deadline-ms") ??
    Math.max(300_000, Math.ceil(FAKE_SESSIONS / PARALLEL_STARTS) * 60_000),
);

const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted.length
      ? (sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)] as number)
      : 0;
  return { p50: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1) ?? 0) };
};

/** Total vs idle CPU time across all cores; the delta over an arm is box utilization. */
function cpuTimes(): { total: number; idle: number } {
  let total = 0;
  let idle = 0;
  for (const cpu of os.cpus()) {
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
    idle += cpu.times.idle;
  }
  return { total, idle };
}
const cpuPct = (a: { total: number; idle: number }, b: { total: number; idle: number }) => {
  const d = b.total - a.total;
  return d > 0 ? round((1 - (b.idle - a.idle) / d) * 100) : 0;
};

/** The session fields the bench reads from `GET /sessions`. */
interface BenchSession {
  id: string;
  status: string;
  queuedMessages?: number;
  startError?: string | null;
  workspace?: { starting?: { step: string; since: string } | null } | null;
}

interface LatencyStats {
  p50: number;
  p95: number;
  max: number;
}

/** The starts past the 30 that fit the scenario: the ones that wait longest for a slot. */
interface QueueTail {
  starts: number;
  queueWaitMs: LatencyStats;
  endToEndMs: LatencyStats;
}

/** What one prompt round trip did: the server awaits the runner's session.send when it delivers. */
interface SendResult {
  sessions: number;
  failures: number;
  timeoutFailures: number;
  failureMessages: string[];
  statuses: { sent: number; queued: number; steered: number };
  /** POST /sessions/:id/messages -> its answer (the session.send round trip when delivered). */
  requestMs: LatencyStats;
}

interface ArmResult {
  arm: string;
  sessions: number;
  failures: number;
  timeoutFailures: number;
  failureMessages: string[];
  wallMs: number;
  startsPerMinute: number;
  maxConcurrent: number;
  /** POST (or call) -> idle: the same measurement as `startMs`, named for what it includes. */
  startMs: LatencyStats;
  /** Time from launch until the start left the "waiting for a start slot" step; 0 if never queued. */
  queueWaitMs: LatencyStats;
  /** Starts 31+ (index >= 30) when more than 30 were launched: the queue tail (#114 follow-up). */
  beyond30?: QueueTail;
  /** Prompt round trips after the starts: send under load, with the turn they started (#114). */
  send?: SendResult;
  /** Box-wide node.exe processes around the arm: a proxy for concurrent agent sessions, not a count. */
  boxNodeProcesses: { before: number; after: number };
  boxCpuPct: number;
  benchRssMb: number;
}

function verdict(arm: ArmResult): string {
  const tail = arm.beyond30
    ? `, 31st+ queueWait p50=${arm.beyond30.queueWaitMs.p50}ms p95=${arm.beyond30.queueWaitMs.p95}ms endToEnd p95=${arm.beyond30.endToEndMs.p95}ms`
    : "";
  const send = arm.send
    ? `, send failures=${arm.send.failures} (timeout=${arm.send.timeoutFailures}) p50=${arm.send.requestMs.p50}ms p95=${arm.send.requestMs.p95}ms`
    : "";
  return (
    `${arm.arm}: ${arm.sessions} starts, failures=${arm.failures} (timeout=${arm.timeoutFailures}), ` +
    `p50=${arm.startMs.p50}ms p95=${arm.startMs.p95}ms, queueWait p50=${arm.queueWaitMs.p50}ms p95=${arm.queueWaitMs.p95}ms${tail}${send}, ` +
    `${arm.startsPerMinute}/min, maxConcurrent=${arm.maxConcurrent}, wall=${round(arm.wallMs)}ms, boxCpu=${arm.boxCpuPct}%, boxNode=${arm.boxNodeProcesses.before}/${arm.boxNodeProcesses.after}`
  );
}

/** Box-wide node.exe processes: a load proxy (this bench's own children included), -1 if unknown. */
function nodeProcesses(): number {
  try {
    const out =
      process.platform === "win32"
        ? execFileSync("tasklist", ["/FI", "IMAGENAME eq node.exe", "/NH"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          })
        : execFileSync("sh", ["-c", "ps -A -o comm= | grep -c '^node' || true"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          });
    return process.platform === "win32"
      ? (out.match(/node\.exe/gi) ?? []).length
      : Number(out.trim());
  } catch {
    return -1;
  }
}

async function runFake(count: number): Promise<ArmResult> {
  const cpu0 = cpuTimes();
  const nodeBefore = nodeProcesses();
  const t0 = performance.now();
  const h = await startHarness({ parallelStarts: PARALLEL_STARTS });
  let inFlight = 0;
  let maxConcurrent = 0;
  const latencies: number[] = [];
  const queueWaits: number[] = [];
  const completed: Array<{ index: number; queueWaitMs: number; endToEndMs: number }> = [];
  const failureMessages: string[] = [];
  let failures = 0;
  let timeoutFailures = 0;
  let send: SendResult | undefined;
  const sendRequestMs: number[] = [];
  const sendStatuses = { sent: 0, queued: 0, steered: 0 };
  const sendFailureMessages: string[] = [];
  let sendFailures = 0;
  let sendTimeoutFailures = 0;
  try {
    // Launch every POST concurrently, then watch all of them with ONE shared poll loop:
    // per-session polling at 50ms would itself saturate the in-process server and measure
    // the bench's own polling load instead of start behaviour.
    const pending = new Map<string, { t: number; index: number }>();
    // Queue wait (#114 follow-up): when the start first showed the "waiting" step, and when
    // a later step began (the slot was taken). Both from the session's own step timestamps.
    const waitingSince = new Map<string, number>();
    const slotAt = new Map<string, number>();
    const startedIds: string[] = [];
    const listSessions = async (): Promise<BenchSession[]> => {
      const body = (await h.api("GET", "/sessions")).body as
        | BenchSession[]
        | { sessions: BenchSession[] };
      return Array.isArray(body) ? body : (body.sessions ?? []);
    };
    const posts = Array.from({ length: count }, async (_, i) => {
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      const t = performance.now();
      try {
        const res = await h.api("POST", "/sessions", {
          projectId: h.projectId,
          provider: "fake",
          purpose: `StartLoad ${i}`,
          input: { text: "hello" },
        });
        const started = StartSessionResponse.parse(res.body);
        if (started.status !== "started") throw new Error(`not started: ${started.status}`);
        pending.set(started.sessionId, { t, index: i });
      } catch (error) {
        failures++;
        failureMessages.push(error instanceof Error ? error.message : String(error));
      } finally {
        inFlight--;
      }
    });
    await Promise.all(posts);
    const startedAt = performance.now();
    while (pending.size > 0) {
      const sessions = await listSessions();
      const byId = new Map(sessions.map((s) => [s.id, s]));
      for (const [id, entry] of [...pending]) {
        const s = byId.get(id);
        const starting = s?.workspace?.starting;
        if (starting?.step === "waiting") {
          if (!waitingSince.has(id)) waitingSince.set(id, Date.parse(starting.since));
        } else if (waitingSince.has(id) && !slotAt.has(id)) {
          slotAt.set(id, starting?.since ? Date.parse(starting.since) : performance.now());
        }
        const done = (queueWaitMs: number) => {
          const endToEndMs = performance.now() - entry.t;
          latencies.push(endToEndMs);
          queueWaits.push(queueWaitMs);
          completed.push({ index: entry.index, queueWaitMs, endToEndMs });
          startedIds.push(id);
          pending.delete(id);
        };
        if (s?.status === "idle") {
          done(
            waitingSince.has(id)
              ? Math.max(
                  0,
                  (slotAt.get(id) ?? performance.now()) - (waitingSince.get(id) as number),
                )
              : 0,
          );
        } else if (s?.status === "failed") {
          failures++;
          const errorText = s.startError ?? "";
          if (/timed out|timeout/i.test(errorText)) timeoutFailures++;
          failureMessages.push(`session failed: ${errorText || s.status}`);
          pending.delete(id);
        } else if (performance.now() - startedAt > START_DEADLINE_MS) {
          failures++;
          timeoutFailures++;
          failureMessages.push(
            `start deadline ${START_DEADLINE_MS}ms exceeded (status ${s?.status ?? "unknown"})`,
          );
          pending.delete(id);
        }
      }
      if (pending.size > 0) await new Promise((r) => setTimeout(r, 250));
    }

    // Send arm (#114 follow-up): prompt every started session at once. When the server
    // delivers, it awaits the runner's `session.send` (30 s default deadline), which is
    // what times out under load; the POST latency is that round trip, and a "queued"
    // answer is the server's outbox taking it without calling the runner yet.
    await Promise.all(
      startedIds.map(async (id) => {
        const t = performance.now();
        try {
          const res = await h.api("POST", `/sessions/${id}/messages`, {
            input: { text: "again" },
          });
          if (res.status >= 400)
            throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
          const answer = SendMessageResponse.parse(res.body);
          sendStatuses[answer.status]++;
          sendRequestMs.push(performance.now() - t);
        } catch (error) {
          sendFailures++;
          const message = error instanceof Error ? error.message : String(error);
          if (/timed out|timeout|abort/i.test(message)) sendTimeoutFailures++;
          sendFailureMessages.push(message.slice(0, 200));
        }
      }),
    );
    send = {
      sessions: startedIds.length,
      failures: sendFailures,
      timeoutFailures: sendTimeoutFailures,
      failureMessages: sendFailureMessages.slice(0, 5),
      statuses: sendStatuses,
      requestMs: stats(sendRequestMs),
    };
  } finally {
    await h.close();
  }
  const wallMs = performance.now() - t0;
  // The starts past the first 30 are the queue tail: with admission far below the launch
  // count they are the ones that wait longest, so their wait is the user-visible "stuck
  // on Starting" time the audit asked to measure explicitly.
  const tail = completed.filter((c) => c.index >= 30);
  const beyond30 =
    count > 30 && tail.length > 0
      ? {
          starts: tail.length,
          queueWaitMs: stats(tail.map((c) => c.queueWaitMs)),
          endToEndMs: stats(tail.map((c) => c.endToEndMs)),
        }
      : undefined;
  return {
    arm: "fake-concurrent",
    sessions: count,
    failures,
    timeoutFailures,
    failureMessages: failureMessages.slice(0, 5),
    wallMs: round(wallMs),
    startsPerMinute: round(count / (wallMs / 60_000)),
    maxConcurrent,
    startMs: stats(latencies),
    queueWaitMs: stats(queueWaits),
    ...(beyond30 ? { beyond30 } : {}),
    ...(send ? { send } : {}),
    boxNodeProcesses: { before: nodeBefore, after: nodeProcesses() },
    boxCpuPct: cpuPct(cpu0, cpuTimes()),
    benchRssMb: round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
  };
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(scriptDir, "../../../packages/providers/test/fixtures/fake-opencode/opencode.mjs"),
};

async function runServe(count: number, delayMs: number, arm: string): Promise<ArmResult> {
  const cwd = mkdtempSync(join(os.tmpdir(), "codeden-start-load-"));
  const cpu0 = cpuTimes();
  const nodeBefore = nodeProcesses();
  const t0 = performance.now();
  let inFlight = 0;
  let maxConcurrent = 0;
  const latencies: number[] = [];
  const failureMessages: string[] = [];
  let failures = 0;
  let timeoutFailures = 0;
  const servers: OpenCodeServer[] = [];
  process.env.FAKE_OPENCODE_URL_DELAY_MS = String(delayMs);
  try {
    const one = async (): Promise<void> => {
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      const t = performance.now();
      try {
        const server = await OpenCodeServer.start(fakeOpenCode, { cwd });
        servers.push(server);
        latencies.push(performance.now() - t);
      } catch (error) {
        failures++;
        const message = error instanceof Error ? error.message : String(error);
        if (/did not start within|timed out|abort/i.test(message)) timeoutFailures++;
        failureMessages.push(message.slice(0, 300));
      } finally {
        inFlight--;
      }
    };
    await Promise.all(Array.from({ length: count }, () => one()));
  } finally {
    delete process.env.FAKE_OPENCODE_URL_DELAY_MS;
    await Promise.all(servers.splice(0).map((s) => s.close().catch(() => undefined)));
    rmSync(cwd, { recursive: true, force: true });
  }
  const wallMs = performance.now() - t0;
  return {
    arm,
    sessions: count,
    failures,
    timeoutFailures,
    failureMessages: failureMessages.slice(0, 5),
    wallMs: round(wallMs),
    startsPerMinute: round(count / (wallMs / 60_000)),
    maxConcurrent,
    startMs: stats(latencies),
    queueWaitMs: stats([]),
    boxNodeProcesses: { before: nodeBefore, after: nodeProcesses() },
    boxCpuPct: cpuPct(cpu0, cpuTimes()),
    benchRssMb: round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
  };
}

function gitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: join(scriptDir, "../../.."),
      encoding: "utf8",
    }).trim();
  } catch {
    return "unknown";
  }
}

const arms: ArmResult[] = [];
if (!flag("skip-fake")) arms.push(await runFake(FAKE_SESSIONS));
if (!flag("skip-serve"))
  arms.push(await runServe(SESSIONS, SERVE_DELAY_MS, "serve-ready-concurrent"));
if (!flag("skip-slow"))
  arms.push(await runServe(SLOW_SESSIONS, SLOW_SERVE_DELAY_MS, "serve-ready-slow"));

const report = {
  issue: 114,
  commit: gitCommit(),
  sourceVersion: SOURCE_VERSION,
  machine: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    cores: os.cpus().length,
    availableParallelism: os.availableParallelism(),
    memoryBytes: os.totalmem(),
    loadavg: os.loadavg(),
  },
  parallelStarts: PARALLEL_STARTS,
  startDeadlineMs: START_DEADLINE_MS,
  arms,
  caveats: [
    "One sample on a shared machine; repeat before comparing small deltas.",
    "Box CPU is sampled from os.cpus() over each arm; per-child provider CPU/RSS is not attributed.",
    "Concurrent box load is the box-wide node.exe count before/after each arm (a proxy for concurrent agent sessions, this bench's own children included) plus box CPU: the box may be deliberately busy with agent-per-issue work.",
    "Fake arm provider is in-process; serve arms use the fake-opencode stub, not a real opencode binary.",
    `Admission pinned at CODEDEN_PARALLEL_STARTS=${PARALLEL_STARTS} (the 6-core default min(4,cores/2)); host cores may differ from the 6-core target.`,
    "fake-concurrent launches more starts than 30 so the 31st+ slot wait (queueWaitMs) and end-to-end latency including that wait are measured; startMs is POST -> idle, so it includes queue time.",
    "The send arm prompts every started session at once: requestMs is the server + runner session.send round trip when delivered (a queued answer returns without calling the runner); queued-message delivery latency is not measured.",
    "Success-path latency is governed by the stub delay / Fake turn, not by the start budget; budgets only decide when a slow start fails.",
  ],
};

if (flag("out")) writeFileSync(option("out") as string, JSON.stringify(report, null, 2));
if (flag("json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    `commit ${report.commit} version ${SOURCE_VERSION} machine ${report.machine.cores} cores ${round(report.machine.memoryBytes / 1024 ** 3)} GB ${report.machine.platform}/${report.machine.arch} node ${report.machine.node}`,
  );
  for (const arm of arms) console.log(verdict(arm));
  console.log(
    "caveats: one shared-machine sample; box CPU only (no per-child attribution); Fake/stub providers, not real CLIs.",
  );
}
process.exitCode = arms.some((a) => a.failures > 0) ? 1 : 0;
