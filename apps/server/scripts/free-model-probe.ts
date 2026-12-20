/**
 * Free-model concurrency probe: how many concurrent short agent turns the FREE models of
 * OpenCode (and OpenCode Go, when the catalog lists it) really take on this machine.
 *
 *   node --import tsx apps/server/scripts/free-model-probe.ts [options]
 *
 * Options:
 *   --models first|all|<id>[,<id>]  which free models to climb (default first)
 *   --counts 2,4,8,16,24           concurrency ladder (default 2,4,8,16,24)
 *   --rounds 1                    rounds of N turns at each level (more samples, more load)
 *   --timeout-ms 120000           per-turn deadline; a turn past it is interrupted
 *   --cooldown-ms 2000            wait between levels that ran cleanly
 *   --default-backoff-ms 60000    wait after a rate limit that names no retry time
 *   --max-backoff-ms 300000       cap on any provider backoff the probe waits
 *   --prompt "..."               the short turn's prompt
 *   --catalog-only               list the live catalog's free models, run nothing
 *   --json                       full machine-readable result instead of the table
 *   --out <path>                 write the JSON result to a file (implies --json's shape)
 *   --markdown                   print the level table as Markdown
 *
 * It is opt-in (never part of `pnpm test`), runs one bounded ladder, and stops climbing as
 * soon as a turn is rate limited or p95 turn latency grows superlinearly (the knee). It never
 * retries a turn in a tight loop: a level runs once, and the provider's backoff is waited out
 * before the probe ends. A hard account limit stops everything.
 *
 * Free status is the same live-catalog reading the free-models-only policy uses
 * (`freeStatusOf` in the OpenCode adapter), so this probe and CodeDen's selection agree.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { freeModelBlockReason, subProviderOf } from "@codeden/contracts";
import {
  freeStatusOf,
  type OcCatalog,
  OpenCodeServer,
  powershell,
  readProviderCatalog,
  resolveExecutable,
} from "@codeden/providers";
import {
  classifyProbeError,
  countOpenCodeServers,
  cpuPercentBetween,
  currentCpu,
  type LatencyPoint,
  type LevelResult,
  type MachineSample,
  matchesModelId,
  type ProbeError,
  type RetryEvent,
  summarizeLevel,
  type TurnResult,
} from "./free-model-probe-lib";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  return value && !value.startsWith("--") ? value : undefined;
};
const numberOption = (name: string, fallback: number): number => {
  const raw = option(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`invalid --${name}: ${raw}`);
  return value;
};
const COUNTS = (option("counts") ?? "2,4,8,16,24")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => {
    const n = Number(s);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid --counts value: ${s}`);
    return n;
  });
COUNTS.sort((a, b) => a - b);
const ROUNDS = Math.max(1, Math.floor(numberOption("rounds", 1)));
const TIMEOUT_MS = numberOption("timeout-ms", 120_000);
const COOLDOWN_MS = numberOption("cooldown-ms", 2000);
const DEFAULT_BACKOFF_MS = numberOption("default-backoff-ms", 60_000);
const MAX_BACKOFF_MS = numberOption("max-backoff-ms", 300_000);
const PROMPT = option("prompt") ?? "Reply with exactly one word: pong";
const MODELS = option("models") ?? "first";
const OUT = option("out");

/** The probe's own sessions get no tools: a short turn is one text answer, nothing else. */
const PROBE_PERMISSIONS = ["edit", "shell", "external_directory", "webfetch"].map((action) => ({
  action,
  resource: "*",
  effect: "deny",
}));

interface OcEventLite {
  type: string;
  data?: {
    sessionID?: string;
    error?: { type?: string; message?: string; status?: number; retryAfterMs?: number };
    attempt?: number;
    at?: number;
  };
}

/** Routes SSE events to the turn watching a session id. */
class EventHub {
  private readonly watchers = new Map<string, (event: OcEventLite) => void>();
  watch(sessionID: string, handler: (event: OcEventLite) => void): void {
    this.watchers.set(sessionID, handler);
  }
  unwatch(sessionID: string): void {
    this.watchers.delete(sessionID);
  }
  handle(event: OcEventLite): void {
    const id = event.data?.sessionID;
    if (id) this.watchers.get(id)?.(event);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const round = (n: number, digits = 0) => Math.round(n * 10 ** digits) / 10 ** digits;
const mb = (bytes: number) => round(bytes / 1024 / 1024);

function execText(file: string, commandArgs: string[], timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      file,
      commandArgs,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => resolve(err && !stdout ? "" : String(stdout)),
    );
  });
}

/** The process table's command lines, for counting OpenCode servers. */
async function processCommandLines(): Promise<string[]> {
  if (process.platform === "win32") {
    const script =
      "Get-CimInstance Win32_Process -Property CommandLine | ForEach-Object { $_.CommandLine }";
    const out = await execText(powershell(), ["-NoProfile", "-NonInteractive", "-Command", script]);
    return out.split(/\r?\n/).filter((line) => line.trim().length > 0);
  }
  const out = await execText("ps", ["-A", "-o", "command="]);
  return out.split("\n").filter((line) => line.trim().length > 0);
}

async function machineSample(
  cpuBefore: ReturnType<typeof currentCpu>,
  cpuAfter: ReturnType<typeof currentCpu>,
  freeRamMin: number,
): Promise<MachineSample> {
  const servers = countOpenCodeServers(await processCommandLines());
  return {
    cpuPercent: round(cpuPercentBetween(cpuBefore, cpuAfter)),
    freeRamMb: mb(freeRamMin),
    totalRamMb: mb(os.totalmem()),
    openCodeServers: servers,
  };
}

interface LevelOptions {
  server: OpenCodeServer;
  events: EventHub;
  directory: string;
  model: { providerID: string; id: string };
  concurrency: number;
  rounds: number;
  previous?: LatencyPoint;
}

/** Run one N-concurrent level: fresh sessions, one short turn each, no retries. */
async function runLevel(opts: LevelOptions): Promise<LevelResult> {
  const { server, events, model } = opts;
  const turns: TurnResult[] = [];
  const retryEvents: RetryEvent[] = [];
  const cpuBefore = currentCpu();
  let freeRamMin = os.freemem();

  const runTurn = async (index: number): Promise<TurnResult> => {
    const created = await server.client
      .post<{ data: { id: string } }>("/api/session", {
        location: { directory: opts.directory },
        model,
        permissions: PROBE_PERMISSIONS,
      })
      .then((value) => value)
      .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
    if (created instanceof Error)
      return {
        index,
        ok: false,
        turnMs: 0,
        error: classifyProbeError({ message: created.message }),
      };
    const sessionID = created.data.id;
    let startedAt: number | undefined;
    type Outcome =
      | { type: "succeeded" }
      | { type: "failed" | "interrupted"; error: ProbeError }
      | { type: "timeout" };
    const terminal = new Promise<Outcome>((resolve) => {
      events.watch(sessionID, (event) => {
        if (event.type === "session.execution.started") startedAt ??= performance.now();
        if (event.type === "session.retry.scheduled") {
          retryEvents.push({
            attempt: event.data?.attempt ?? 0,
            ...(event.data?.at !== undefined ? { at: event.data.at } : {}),
            error: classifyProbeError({
              message: event.data?.error?.message ?? "retry scheduled",
              ...(event.data?.error?.type ? { type: event.data.error.type } : {}),
              ...(event.data?.error?.status !== undefined
                ? { status: event.data.error.status }
                : {}),
              ...(event.data?.error?.retryAfterMs !== undefined
                ? { retryAfterMs: event.data.error.retryAfterMs }
                : {}),
            }),
          });
        }
        if (
          event.type === "session.execution.succeeded" ||
          event.type === "session.execution.failed" ||
          event.type === "session.execution.interrupted"
        ) {
          const raw = event.data?.error;
          resolve(
            event.type === "session.execution.succeeded"
              ? { type: "succeeded" }
              : {
                  type: event.type === "session.execution.failed" ? "failed" : "interrupted",
                  error: classifyProbeError({
                    message: raw?.message ?? event.type,
                    ...(raw?.type ? { type: raw.type } : {}),
                    ...(raw?.status !== undefined ? { status: raw.status } : {}),
                    ...(raw?.retryAfterMs !== undefined ? { retryAfterMs: raw.retryAfterMs } : {}),
                  }),
                },
          );
        }
      });
    });
    const sentAt = performance.now();
    const posted = await server.client
      .post(`/api/session/${encodeURIComponent(sessionID)}/prompt`, { text: PROMPT })
      .then(() => undefined)
      .catch((error: unknown) => error);
    if (posted instanceof Error) {
      events.unwatch(sessionID);
      return {
        index,
        ok: false,
        turnMs: round(performance.now() - sentAt),
        error: classifyProbeError({ message: posted.message }),
      };
    }
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      terminal,
      new Promise<{ type: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ type: "timeout" }), TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    events.unwatch(sessionID);
    const turnMs = round(performance.now() - sentAt);
    if (outcome.type === "timeout") {
      // Stop the turn on the provider side; nobody waits for this.
      void server.client
        .post(`/api/session/${encodeURIComponent(sessionID)}/interrupt`)
        .catch(() => {});
      return {
        index,
        ok: false,
        turnMs,
        ...(startedAt !== undefined ? { startMs: round(startedAt - sentAt) } : {}),
        error: classifyProbeError({
          type: "ProbeTimeout",
          message: `no terminal event within ${TIMEOUT_MS}ms`,
        }),
      };
    }
    return {
      index,
      ok: outcome.type === "succeeded",
      turnMs,
      ...(startedAt !== undefined ? { startMs: round(startedAt - sentAt) } : {}),
      ...(outcome.type === "succeeded" ? {} : { error: outcome.error }),
    };
  };

  const sampler = setInterval(() => {
    freeRamMin = Math.min(freeRamMin, os.freemem());
  }, 500);
  try {
    for (let round = 0; round < opts.rounds; round++) {
      const batch = await Promise.all(
        Array.from({ length: opts.concurrency }, (_, i) => runTurn(round * opts.concurrency + i)),
      );
      turns.push(...batch);
      if (round < opts.rounds - 1) await sleep(COOLDOWN_MS);
    }
  } finally {
    clearInterval(sampler);
  }
  const machine = await machineSample(cpuBefore, currentCpu(), freeRamMin);
  const level = summarizeLevel({
    model: `${model.providerID}/${model.id}`,
    concurrency: opts.concurrency,
    turns,
    machine,
    retryEvents,
    ...(opts.previous ? { previous: opts.previous } : {}),
  });
  // A scheduled retry's `at` is the provider's own next-attempt time; respect it too.
  const scheduled = Math.max(0, ...retryEvents.map((r) => (r.at ? r.at - Date.now() : 0)));
  if (scheduled > level.backoffMs) level.backoffMs = scheduled;
  return level;
}

function formatLevel(level: LevelResult): string {
  const errors = level.errors
    .map(
      (g) =>
        `${g.class} x${g.count}: ${g.messages.map((m) => `${m.message} (x${m.count})`).join(" | ")}`,
    )
    .join("; ");
  return [
    `N=${String(level.concurrency).padEnd(3)}`,
    `${level.succeeded}/${level.requested} ok`.padEnd(10),
    `start p50/p95 ${level.startLatency.p50}/${level.startLatency.p95} ms`.padEnd(30),
    `turn p50/p95 ${level.turnLatency.p50}/${level.turnLatency.p95} ms`.padEnd(32),
    `cpu ${level.machine.cpuPercent}%`.padEnd(10),
    `free RAM ${level.machine.freeRamMb}/${level.machine.totalRamMb} MB`.padEnd(24),
    `OC servers ${level.machine.openCodeServers}`.padEnd(14),
    errors ? `errors: ${errors}` : "errors: none",
    level.kneeReason ? `KNEE: ${level.kneeReason}` : "",
    level.hardLimit ? "HARD LIMIT" : "",
  ]
    .filter(Boolean)
    .join("  ");
}

function markdownRow(level: LevelResult): string {
  const errors = level.errors.map((g) => `${g.class} x${g.count}`).join(", ") || "-";
  return `| ${level.concurrency} | ${level.succeeded}/${level.requested} | ${level.startLatency.p50}/${level.startLatency.p95} | ${level.turnLatency.p50}/${level.turnLatency.p95} | ${level.machine.cpuPercent}% | ${level.machine.freeRamMb} | ${level.machine.openCodeServers} | ${errors} | ${level.kneeReason ?? "-"} |`;
}

interface CatalogEntry {
  id: string;
  name: string;
  status?: string;
  context?: number;
  subProvider: string | null;
  policyBlock: string | null;
}

function catalogReport(catalog: OcCatalog): {
  providers: { id: string; name: string }[];
  defaultModel: string | null;
  free: CatalogEntry[];
  freeCount: number;
} {
  const free: CatalogEntry[] = [];
  for (const m of catalog.models) {
    if (!m.id || m.enabled === false || m.status === "deprecated") continue;
    if (freeStatusOf(m) !== true) continue;
    const id = `${m.providerID}/${m.id}`;
    free.push({
      id,
      name: m.name ?? m.id,
      ...(m.status ? { status: m.status } : {}),
      ...(m.limit?.context ? { context: m.limit.context } : {}),
      subProvider: subProviderOf(id),
      policyBlock: freeModelBlockReason({ id, free: true }, "opencode"),
    });
  }
  return {
    providers: catalog.providers.map((p) => ({ id: p.id, name: p.name ?? p.id })),
    defaultModel: catalog.defaultModel
      ? `${catalog.defaultModel.providerID}/${catalog.defaultModel.id}`
      : null,
    free,
    freeCount: free.length,
  };
}

function pickModels(free: readonly CatalogEntry[], wanted: string): CatalogEntry[] {
  if (wanted === "all") return [...free];
  if (wanted === "first") return free.length ? [free[0] as CatalogEntry] : [];
  const ids = wanted
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.map((id) => {
    const found = free.find((m) => matchesModelId(m.id, id));
    if (!found) throw new Error(`--models: ${id} is not a free model in the live catalog`);
    return found;
  });
}

async function main(): Promise<void> {
  const exe = resolveExecutable("opencode");
  if (!exe) throw new Error("opencode is not on PATH; install it first");
  const home = mkdtempSync(join(os.tmpdir(), "codeden-free-probe-"));
  const abort = new AbortController();
  const server = await OpenCodeServer.start(exe, {
    cwd: home,
    signal: abort.signal,
    requestTimeoutMs: 120_000,
  });
  const levels: LevelResult[] = [];
  const stopped: string[] = [];
  try {
    let catalog = await readProviderCatalog(server.client, abort.signal);
    let report = catalogReport(catalog);
    // OpenCode activates its providers a moment after start-up, and one can arrive after
    // the catalog settles (its known limit). When specific models were asked for, give a
    // missing one a few more reads instead of failing on the first snapshot.
    if (!flag("catalog-only") && MODELS !== "first" && MODELS !== "all") {
      const ids = MODELS.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (
        let attempt = 0;
        attempt < 3 && !ids.every((id) => report.free.some((m) => matchesModelId(m.id, id)));
        attempt++
      ) {
        await sleep(5000);
        catalog = await readProviderCatalog(server.client, abort.signal);
        report = catalogReport(catalog);
      }
    }
    if (flag("json")) {
      // The catalog goes into the JSON result below; keep the human lines off stdout.
    } else {
      console.log(
        `providers: ${report.providers.map((p) => `${p.id} (${p.name})`).join(", ") || "none"}`,
      );
      console.log(`default model: ${report.defaultModel ?? "none"}`);
      console.log(`free models in the live catalog: ${report.freeCount}`);
      for (const m of report.free) {
        console.log(
          `  ${m.id}  ${m.status ?? ""}${m.context ? ` context ${m.context}` : ""}${m.policyBlock ? `  BLOCKED: ${m.policyBlock}` : ""}`,
        );
      }
      console.log("");
    }
    if (flag("catalog-only")) {
      if (flag("json"))
        console.log(JSON.stringify({ machine: machineOf(), catalog: report }, null, 2));
      return;
    }
    const selected = pickModels(report.free, MODELS);
    if (selected.length === 0) throw new Error("the live catalog lists no free model to probe");
    const events = new EventHub();
    await server.client.subscribe((event) => events.handle(event as OcEventLite), abort.signal);
    let hardStop = false;
    for (const model of selected) {
      if (hardStop) break;
      const [providerID, ...rest] = model.id.split("/");
      const ref = { providerID: providerID as string, id: rest.join("/") };
      let previous: LatencyPoint | undefined;
      console.log(`== ${model.id} ==`);
      for (const concurrency of COUNTS) {
        const level = await runLevel({
          server,
          events,
          directory: home,
          model: ref,
          concurrency,
          rounds: ROUNDS,
          ...(previous ? { previous } : {}),
        });
        levels.push(level);
        if (!flag("json")) console.log(flag("markdown") ? markdownRow(level) : formatLevel(level));
        if (level.hardLimit) {
          stopped.push(`${model.id} at N=${concurrency}: hard limit`);
          hardStop = true;
          break;
        }
        if (level.stopLadder) {
          const rateLimited = level.errors.some((g) => g.class === "rate_limited");
          const wait = rateLimited
            ? Math.min(MAX_BACKOFF_MS, level.backoffMs || DEFAULT_BACKOFF_MS)
            : 0;
          stopped.push(
            `${model.id} at N=${concurrency}: ${level.kneeReason ?? "stopped"}${wait ? `; waited ${wait} ms before ending` : ""}`,
          );
          if (wait) await sleep(wait);
          break;
        }
        previous = {
          concurrency,
          p50TurnMs: level.turnLatency.p50,
          p95TurnMs: level.turnLatency.p95,
        };
        await sleep(COOLDOWN_MS);
      }
    }
    const payload = { machine: machineOf(), catalog: report, levels, stopped };
    if (OUT) {
      writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`);
    } else if (flag("json")) {
      console.log(JSON.stringify(payload, null, 2));
    } else if (stopped.length) {
      console.log(`\nstopped: ${stopped.join("; ")}`);
    }
  } finally {
    abort.abort();
    await server.close();
    rmSync(home, { recursive: true, force: true });
  }
}

function machineOf() {
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    cores: os.cpus().length,
    totalRamMb: mb(os.totalmem()),
    cpu: os.cpus()[0]?.model ?? "unknown",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
