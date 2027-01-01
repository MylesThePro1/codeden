import { join } from "node:path";
import type {
  ProviderCapabilities,
  RunnerRecord,
  SandboxSummary,
  Settings,
} from "@codeden/contracts";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import { ServiceError } from "../services/errors";
import { type HeldRecord, LedgerFile } from "./ledger-file";

type Policy = Settings["worktrees"];
/** Provider secrets are deliberately opt-in for each provider. Only the selected
 * provider on its dedicated runner receives the named variables on session.start. */
export function remoteEnv(provider: string, capabilities?: ProviderCapabilities) {
  const data = process.env.CODEDEN_RUNNER_CREDENTIALS;
  if (!data) return undefined;
  const allowed = z.record(
    z.string().regex(/^[A-Z][A-Z0-9_]*(API_KEY|AUTH_TOKEN)$/),
    z.string().min(1),
  );
  try {
    const config = z.record(z.string(), allowed).parse(JSON.parse(data));
    const keys = capabilities?.runnerCredentials;
    if (!keys?.length || !Object.hasOwn(config, provider)) return undefined;
    const env = Object.fromEntries(
      Object.entries(config[provider] ?? {}).filter(
        ([key, value]) =>
          keys.includes(key) &&
          !key.startsWith("CODEDEN_") &&
          !key.startsWith("UPSTASH_") &&
          value.trim().length > 0 &&
          !value.includes("\0"),
      ),
    );
    if (Object.keys(env).length) return env;
  } catch {
    throw new ServiceError(
      503,
      "sandbox_credentials_unavailable",
      "Invalid server runner credential configuration",
    );
  }
  return undefined;
}
const Ledger = z.record(
  z.string(),
  z.object({
    backend: z.enum(["docker", "upstash-box"]),
    start: z.number().nullable(),
    ms: z.number(),
    month: z.string(),
    startedMonth: z.string().optional(),
    cpu: z.number().nonnegative().optional(),
    usd: z.number().nonnegative().optional(),
    baseCpu: z.number().nonnegative().optional(),
    baseUsd: z.number().nonnegative().optional(),
    sampleMonth: z.string().optional(),
  }),
);
export class RunnerLimits {
  private data: z.infer<typeof Ledger> = {};
  private pending = new Map<string, number>();
  private ledger?: LedgerFile;
  constructor(
    private policy?: () => Policy,
    private home?: string,
  ) {
    if (home) this.ledger = new LedgerFile(join(home, "runner-usage.json"));
    this.load();
  }
  /** Reads the ledger; once it can be read, applies the records held while it couldn't. */
  private load() {
    const saved = this.ledger?.read(Ledger.parse);
    if (!saved) return;
    this.data = saved;
    this.ledger?.replay((...record) => this.record(...record));
  }
  private reload() {
    if (this.ledger?.unreadable) this.load();
  }
  private readAgain(kind: string) {
    this.reload();
    this.ledger?.refusePaid(kind);
  }
  /** True while the ledger can't be read: the record is held, and `load` applies it after the
   * earlier ones once it can. */
  private holds(record: HeldRecord): boolean {
    if (!this.ledger?.unreadable) return false;
    this.ledger.hold(record);
    this.load();
    return true;
  }
  private save() {
    if (this.home) writeJsonFile(join(this.home, "runner-usage.json"), this.data);
  }
  record(id: string, backend: string, running: boolean, now = Date.now()) {
    if (backend !== "docker" && backend !== "upstash-box") return;
    if (this.holds([id, backend, running, now])) return;
    const month = new Date(now).toISOString().slice(0, 7);
    const entry = this.data[id];
    const ms = entry ? this.elapsed(entry, now) : 0;
    this.data[id] = {
      ...entry,
      backend,
      month,
      start: running ? now : null,
      ms,
      startedMonth: entry?.startedMonth ?? entry?.month ?? month,
    };
    this.save();
  }
  /** Keep high-water marks even after deletion. A counter that straddles
   * midnight UTC has no exact split, so baseline it at the first new sample. */
  observe(records: RunnerRecord[], items: SandboxSummary[]) {
    this.reload();
    const month = new Date().toISOString().slice(0, 7);
    let changed = false;
    for (const item of items) {
      const r = records.find((r) => r.backend === "upstash-box" && r.sandboxRef === item.container);
      if (!r) continue;
      const e = this.data[r.id];
      if (!e) continue;
      const before = JSON.stringify(e);
      if (e.sampleMonth !== month) {
        e.sampleMonth = month;
        e.baseCpu = undefined;
        e.baseUsd = undefined;
      }
      if (
        typeof item.cpuSeconds === "number" &&
        Number.isFinite(item.cpuSeconds) &&
        item.cpuSeconds >= 0
      ) {
        e.cpu = Math.max(e.cpu ?? 0, item.cpuSeconds);
        e.baseCpu ??= (e.startedMonth ?? e.month) === month ? 0 : e.cpu;
      }
      if (
        typeof item.computeUsd === "number" &&
        Number.isFinite(item.computeUsd) &&
        item.computeUsd >= 0
      ) {
        e.usd = Math.max(e.usd ?? 0, item.computeUsd);
        e.baseUsd ??= (e.startedMonth ?? e.month) === month ? 0 : e.usd;
      }
      if (before !== JSON.stringify(e)) changed = true;
    }
    if (changed) this.save();
  }
  private elapsed(entry: z.infer<typeof Ledger>[string], now: number) {
    const month = new Date(now).toISOString().slice(0, 7);
    return (
      (entry.month === month ? entry.ms : 0) +
      (entry.start === null
        ? 0
        : Math.max(0, now - Math.max(entry.start, Date.parse(`${month}-01T00:00:00Z`))))
    );
  }
  paused(id: string) {
    return this.data[id]?.start === null;
  }
  usage() {
    return (["docker", "upstash-box"] as const).map((backend) => {
      const activeMinutes =
        Object.values(this.data)
          .filter((e) => e.backend === backend)
          .reduce((n, e) => n + this.elapsed(e, Date.now()), 0) / 60000;
      const month = new Date().toISOString().slice(0, 7);
      const boxes = Object.values(this.data).filter(
        (e) =>
          e.backend === "upstash-box" &&
          (e.month === month || e.start !== null || e.sampleMonth === month),
      );
      const samples = boxes.filter((e) => e.sampleMonth === month);
      const sum = (key: "usd" | "cpu", base: "baseUsd" | "baseCpu") => {
        const known = samples.filter((e) => e[key] !== undefined && e[base] !== undefined);
        return known.length
          ? known.reduce((n, e) => n + ((e[key] ?? 0) - (e[base] ?? 0)), 0)
          : undefined;
      };
      return {
        backend,
        activeMinutes,
        ...(backend === "upstash-box" && boxes.length
          ? {
              observedUsd: sum("usd", "baseUsd"),
              observedCpuSeconds: sum("cpu", "baseCpu"),
              incomplete: boxes.some(
                (e) =>
                  e.sampleMonth !== month || e.baseUsd === undefined || e.startedMonth !== month,
              ),
            }
          : {}),
        estimatedUsd:
          backend === "docker" ? 0 : (activeMinutes * (this.policy?.().hourlyUsd ?? 0)) / 60,
      };
    });
  }
  check(kind: string, records: RunnerRecord[], create: boolean) {
    this.readAgain(kind);
    const pending = this.pending.get(kind) ?? 0;
    const policy = this.policy?.();
    if (policy) {
      const retained = records.filter((r) => r.backend === kind && r.state !== "deleted");
      const active = retained.filter((r) => this.data[r.id]?.start !== null);
      const fail = (why: string) => {
        throw new ServiceError(503, "runner_limit", `${why}. Check Settings → Storage & runners.`);
      };
      if (create && retained.length + pending >= policy.maxRetained)
        fail("Retained runner limit reached");
      if (active.length + pending >= policy.maxRunners) fail("Concurrent runner limit reached");
      if (
        kind === "upstash-box" &&
        policy.monthlyUsd > 0 &&
        (!policy.hourlyUsd ||
          this.usage().some(
            (u) => Math.max(u.estimatedUsd, u.observedUsd ?? 0) >= policy.monthlyUsd,
          ))
      )
        fail("Estimated monthly cost limit reached or hourly rate missing");
    }
  }
  async admit<T>(kind: string, records: RunnerRecord[], create: boolean, fn: () => Promise<T>) {
    this.check(kind, records, create);
    const pending = this.pending.get(kind) ?? 0;
    this.pending.set(kind, pending + 1);
    try {
      return await fn();
    } finally {
      this.pending.set(kind, (this.pending.get(kind) ?? 1) - 1);
    }
  }
}
