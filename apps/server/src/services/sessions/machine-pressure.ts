/** Machine load measurements used only by cached admission decisions. */
export interface MachinePressureReading {
  /** Busy CPU share, 0 to 100; null until the sampler can compare two readings. */
  cpuPercent: number | null;
  availableBytes: number;
  totalBytes: number;
}

/** A sustained pressure condition holding new agent turns and heavy builds. */
export interface MachinePressure {
  reason: "cpu" | "memory" | "cpu_memory";
  cpuPercent?: number;
  availableBytes?: number;
  totalBytes?: number;
}

export interface MachinePressureDeps {
  /** Existing cached system-usage sampler, or an injectable probe in tests. */
  probe: () => Promise<MachinePressureReading>;
  now?: () => number;
  intervalMs?: number;
  recoveryMs?: number;
  probeTimeoutMs?: number;
  log?: (message: string) => void;
}

export const MACHINE_PRESSURE_CPU_PERCENT = 90;
export const MACHINE_PRESSURE_MEMORY_RESERVE_BYTES = 1024 ** 3;
export const MACHINE_PRESSURE_MEMORY_SHARE = 0.1;
export const MACHINE_PRESSURE_RECOVERY_MS = 20_000;
export const MACHINE_PRESSURE_SAMPLE_MS = 5_000;
export const MACHINE_PRESSURE_PROBE_TIMEOUT_MS = 5_000;

/**
 * Samples machine pressure off the admission path. `snapshot` is synchronous and returns only
 * cached state; failed probes fail open. New pressure takes effect immediately, while recovery
 * requires healthy samples to span a quiet window so a brief dip cannot flap admission.
 */
export class MachinePressureMonitor {
  private pressure: MachinePressure | null = null;
  private healthySince: number | null = null;
  private recoverySamples = 0;
  private timer?: NodeJS.Timeout;
  private sampling = false;
  private sampleGeneration = 0;
  private readonly listeners = new Set<(pressure: MachinePressure | null) => void>();
  private readonly now: () => number;
  private lastProbeFailed = false;

  constructor(private readonly deps: MachinePressureDeps) {
    this.now = deps.now ?? Date.now;
  }

  snapshot(): MachinePressure | null {
    return this.pressure ? { ...this.pressure } : null;
  }

  onChange(listener: (pressure: MachinePressure | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    if (this.timer) return;
    void this.sample();
    this.timer = setInterval(
      () => void this.sample(),
      this.deps.intervalMs ?? MACHINE_PRESSURE_SAMPLE_MS,
    );
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.sampleGeneration++;
    this.sampling = false;
  }

  /** Take one probe sample; useful to deterministic tests and the background sampler. */
  async sample(): Promise<void> {
    if (this.sampling) return;
    this.sampling = true;
    const generation = ++this.sampleGeneration;
    try {
      let timeout: NodeJS.Timeout | undefined;
      const reading = await Promise.race([
        this.deps.probe(),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Machine pressure probe timed out")),
            this.deps.probeTimeoutMs ?? MACHINE_PRESSURE_PROBE_TIMEOUT_MS,
          );
        }),
      ]).finally(() => {
        if (timeout) clearTimeout(timeout);
      });
      if (generation !== this.sampleGeneration) return;
      if (
        !Number.isFinite(reading.availableBytes) ||
        reading.availableBytes < 0 ||
        !Number.isFinite(reading.totalBytes) ||
        reading.totalBytes <= 0 ||
        (reading.cpuPercent !== null &&
          (!Number.isFinite(reading.cpuPercent) ||
            reading.cpuPercent < 0 ||
            reading.cpuPercent > 100))
      )
        throw new Error("Machine pressure probe returned invalid readings");
      this.lastProbeFailed = false;

      const memoryThreshold = Math.max(
        MACHINE_PRESSURE_MEMORY_RESERVE_BYTES,
        reading.totalBytes * MACHINE_PRESSURE_MEMORY_SHARE,
      );
      const cpu = reading.cpuPercent !== null && reading.cpuPercent >= MACHINE_PRESSURE_CPU_PERCENT;
      const memory = reading.availableBytes < memoryThreshold;
      if (cpu || memory) {
        this.healthySince = null;
        this.recoverySamples = 0;
        this.setPressure({
          reason: cpu && memory ? "cpu_memory" : cpu ? "cpu" : "memory",
          ...(reading.cpuPercent !== null ? { cpuPercent: reading.cpuPercent } : {}),
          availableBytes: reading.availableBytes,
          totalBytes: reading.totalBytes,
        });
        return;
      }

      if (!this.pressure) return;
      if (reading.cpuPercent === null) {
        this.healthySince = null;
        this.recoverySamples = 0;
        return;
      }
      const now = this.now();
      this.healthySince ??= now;
      this.recoverySamples++;
      if (
        this.recoverySamples >= 2 &&
        now - this.healthySince >= (this.deps.recoveryMs ?? MACHINE_PRESSURE_RECOVERY_MS)
      ) {
        this.healthySince = null;
        this.recoverySamples = 0;
        this.setPressure(null);
      }
    } catch (error) {
      if (generation !== this.sampleGeneration) return;
      this.deps.log?.(`machine pressure: could not read the machine: ${String(error)}`);
      this.healthySince = null;
      this.recoverySamples = 0;
      // Missing readings fail open and nudge waiting queues once per failed probe streak.
      this.pressure = null;
      if (!this.lastProbeFailed) this.notify();
      this.lastProbeFailed = true;
    } finally {
      if (generation === this.sampleGeneration) this.sampling = false;
    }
  }

  private setPressure(next: MachinePressure | null): void {
    if (samePressure(this.pressure, next)) {
      this.pressure = next;
      return;
    }
    this.pressure = next;
    this.lastProbeFailed = false;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot());
      } catch (error) {
        this.deps.log?.(`machine pressure: change listener failed: ${String(error)}`);
      }
    }
  }
}

function samePressure(a: MachinePressure | null, b: MachinePressure | null): boolean {
  return a?.reason === b?.reason;
}

/** Human-readable cause, shared by turn waits, check cards and factory merge-gate details. */
export function machinePressureMessage(pressure: MachinePressure): string {
  const causes =
    pressure.reason === "cpu_memory"
      ? "CPU and memory pressure"
      : pressure.reason === "cpu"
        ? "CPU pressure"
        : "low available memory";
  const readings = [
    pressure.cpuPercent === undefined ? null : `CPU ${pressure.cpuPercent}%`,
    pressure.availableBytes === undefined
      ? null
      : `available memory ${formatBytes(pressure.availableBytes)}${pressure.totalBytes === undefined ? "" : ` of ${formatBytes(pressure.totalBytes)}`}`,
  ].filter((value): value is string => value !== null);
  return `${causes}${readings.length ? ` (${readings.join(", ")})` : ""}; work starts automatically when the machine recovers`;
}

export function formatBytes(bytes: number): string {
  const gib = bytes / 1024 ** 3;
  return `${gib < 10 ? gib.toFixed(1) : Math.round(gib)} GiB`;
}
