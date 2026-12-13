import { join } from "node:path";
import type { RunnerRecord, Settings } from "@codeden/contracts";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../json-file";
import { ServiceError } from "../services/errors";

type Policy = Settings["worktrees"];
/** Provider secrets are deliberately opt-in for each provider. Only the selected
 * provider on its dedicated runner receives the named variables on session.start. */
export function remoteEnv(provider: string) {
  const data = process.env.CODEDEN_RUNNER_CREDENTIALS;
  if (!data) return undefined;
  const allowed = z.record(
    z.string().regex(/^[A-Z][A-Z0-9_]*(API_KEY|AUTH_TOKEN)$/),
    z.string().min(1),
  );
  try {
    const config = z.record(z.string(), allowed).parse(JSON.parse(data));
    if (Object.hasOwn(config, provider) && Object.keys(config[provider] ?? {}).length)
      return config[provider];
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
  }),
);
export class RunnerLimits {
  private data: z.infer<typeof Ledger> = {};
  private pending = new Map<string, number>();
  constructor(
    private policy?: () => Policy,
    private home?: string,
  ) {
    if (home) this.data = Ledger.parse(readJsonFile(join(home, "runner-usage.json")) ?? {});
  }
  record(id: string, backend: string, running: boolean) {
    if (backend !== "docker" && backend !== "upstash-box") return;
    const now = Date.now(),
      month = new Date(now).toISOString().slice(0, 7);
    const entry = this.data[id];
    const ms = entry ? this.elapsed(entry, now) : 0;
    this.data[id] = { backend, month, start: running ? now : null, ms };
    if (this.home) writeJsonFile(join(this.home, "runner-usage.json"), this.data);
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
      return {
        backend,
        activeMinutes,
        estimatedUsd:
          backend === "docker" ? 0 : (activeMinutes * (this.policy?.().hourlyUsd ?? 0)) / 60,
      };
    });
  }
  async admit<T>(kind: string, records: RunnerRecord[], create: boolean, fn: () => Promise<T>) {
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
        (!policy.hourlyUsd || this.usage().some((u) => u.estimatedUsd >= policy.monthlyUsd))
      )
        fail("Estimated monthly cost limit reached or hourly rate missing");
    }
    this.pending.set(kind, pending + 1);
    try {
      return await fn();
    } finally {
      this.pending.set(kind, (this.pending.get(kind) ?? 1) - 1);
    }
  }
}
