import { z } from "zod";

/**
 * Graphics adapters CodeDen can detect, and what each one exposes. Detection only: CodeDen
 * never installs a driver, a CUDA library or a runtime, and every local engine keeps a CPU
 * path. Where each engine actually runs today is the matrix in `docs/gpu.md`.
 */

/** Adapter vendors, read from the adapter's own name. */
export const GpuVendor = z.enum([
  "nvidia",
  "amd",
  "intel",
  "apple",
  "qualcomm",
  "microsoft",
  "other",
]);
export type GpuVendor = z.infer<typeof GpuVendor>;

/**
 * An acceleration API a driver or runtime exposes here:
 * - `cuda`: NVIDIA's compute stack (the CUDA version comes from `nvidia-smi`);
 * - `rocm`: AMD's compute stack on Linux (`rocm-smi`);
 * - `metal`: Apple's GPU API (every Mac with Metal support);
 * - `vulkan`: the cross-vendor API whisper.cpp uses on Windows and Linux;
 * - `directml`: Microsoft's DirectX 12 compute API on Windows.
 */
export const GpuBackend = z.enum(["cuda", "rocm", "metal", "vulkan", "directml"]);
export type GpuBackend = z.infer<typeof GpuBackend>;

/** One graphics adapter, as a bounded probe saw it. Nothing here is a secret. */
export const GpuDevice = z.object({
  /** The adapter's name as the driver reports it, e.g. `NVIDIA GeForce RTX 4090`. */
  name: z.string().min(1).max(200),
  vendor: GpuVendor,
  /** Accelerations this adapter's driver/software exposes, best first; empty when none. */
  backends: z.array(GpuBackend).default([]),
  /** The driver's version, when the tool reports one. */
  driverVersion: z.string().max(100).nullable(),
  /** NVIDIA's CUDA version (from `nvidia-smi`), null for every other vendor. */
  cudaVersion: z.string().max(30).nullable(),
  /** Video memory in bytes, when the tool reports it; null for unified memory. */
  memoryTotalBytes: z.int().nonnegative().nullable(),
  /** The processor and graphics card share one memory (Apple silicon and similar). */
  unifiedMemory: z.boolean(),
});
export type GpuDevice = z.infer<typeof GpuDevice>;

/**
 * The probe's named verdict:
 * - `no-gpu`: no graphics adapter was reported at all;
 * - `gpu-no-driver`: an adapter exists, but no usable driver or API answered (a basic display
 *   adapter, or a card whose vendor driver is not installed);
 * - `gpu`: at least one adapter with a working driver.
 */
export const GpuState = z.enum(["no-gpu", "gpu-no-driver", "gpu"]);
export type GpuState = z.infer<typeof GpuState>;

/**
 * `GET /api/system/gpu`: this machine's graphics adapters and what they can run. Bounded
 * probes only (each command has a short timeout), cached for a minute unless refreshed.
 */
export const GpuProbe = z.object({
  state: GpuState,
  devices: z.array(GpuDevice),
  /** `process.platform-process.arch`, e.g. `win32-x64`. */
  platform: z.string().min(1).max(40),
  /** Which probes answered and which didn't, one short line; never a command's whole output. */
  detail: z.string().max(500).nullable(),
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
});
export type GpuProbe = z.infer<typeof GpuProbe>;

// ---------------------------------------------------------------- parsers (pure, for fakes)

/** The vendor a adapter name belongs to. */
export function gpuVendorOf(name: string): GpuVendor {
  if (/nvidia|geforce|quadro|tesla/i.test(name)) return "nvidia";
  if (/amd|radeon|advanced micro devices|\bati\b/i.test(name)) return "amd";
  if (/intel/i.test(name)) return "intel";
  if (/apple/i.test(name)) return "apple";
  if (/qualcomm|adreno/i.test(name)) return "qualcomm";
  if (/microsoft|parsec/i.test(name)) return "microsoft";
  return "other";
}

/**
 * A size string ("4096 MiB", "8 GB", "512 MB") in bytes. Binary units are used for every
 * suffix, the way graphics tools report video memory; null when nothing parses.
 */
export function parseMemoryBytes(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = /^\s*([\d.]+)\s*(b|kb|kib|mb|mib|gb|gib|tb|tib)?\s*$/i.exec(text);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = (match[2] ?? "b").toLowerCase();
  const factor: Record<string, number> = {
    b: 1,
    kb: 1024,
    kib: 1024,
    mb: 1024 ** 2,
    mib: 1024 ** 2,
    gb: 1024 ** 3,
    gib: 1024 ** 3,
    tb: 1024 ** 4,
    tib: 1024 ** 4,
  };
  return Math.round(value * (factor[unit] ?? 1));
}

/** The parts of one adapter `nvidia-smi` lists with a query. */
export interface NvidiaSmiGpu {
  name: string;
  driverVersion: string | null;
  memoryTotalBytes: number | null;
}

/**
 * `nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits`:
 * one card per line, memory in MiB. A field it can't read is `[N/A]` or empty; that becomes
 * null. Lines without a name are dropped.
 */
export function parseNvidiaSmi(stdout: string): NvidiaSmiGpu[] {
  const gpus: NvidiaSmiGpu[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.split(",").map((p) => p.trim());
    const name = parts[0];
    if (!name || name === "[N/A]" || name.toLowerCase() === "name") continue;
    gpus.push({
      name,
      driverVersion: parts[1] && !/^\[.*\]$/.test(parts[1]) ? parts[1] : null,
      memoryTotalBytes: parts[2] ? parseMemoryBytes(`${parts[2]} MiB`) : null,
    });
  }
  return gpus;
}

/**
 * The CUDA version from `nvidia-smi`'s header (`CUDA Version: 12.4`; newer drivers print
 * `CUDA UMD Version: 13.4`). Null when the header has none.
 */
export function parseNvidiaSmiCudaVersion(stdout: string): string | null {
  return /CUDA(?: UMD)? Version:\s*([\d.]+)/.exec(stdout)?.[1] ?? null;
}

/** One adapter from the Windows `Win32_VideoController` class. */
export interface VideoController {
  name: string;
  driverVersion: string | null;
  /** `AdapterRAM` in bytes; often 0 or wrong for cards over 4 GB, so treat it as a hint. */
  memoryTotalBytes: number | null;
}

/**
 * `Get-CimInstance Win32_VideoController | … | ConvertTo-Json -Compress`: one object or an
 * array. Keeps every adapter (the caller classifies basic display and remote adapters), in
 * the order Windows lists them. Unreadable JSON is no adapters.
 */
export function parseWindowsVideoControllers(json: string): VideoController[] {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  const entries = Array.isArray(value) ? value : [value];
  const controllers: VideoController[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const name = typeof row.Name === "string" ? row.Name.trim() : "";
    if (!name) continue;
    const driver = typeof row.DriverVersion === "string" ? row.DriverVersion.trim() : "";
    const ram = typeof row.AdapterRAM === "number" ? row.AdapterRAM : null;
    controllers.push({
      name,
      driverVersion: driver || null,
      // AdapterRAM is a 32-bit field: over 4 GB it wraps, so only small positive values count.
      memoryTotalBytes: ram !== null && ram > 0 && ram <= 4294967296 ? ram : null,
    });
  }
  return controllers;
}

/** The Windows software adapter that means a screen works but no GPU driver is installed. */
export function isBasicDisplayAdapter(name: string): boolean {
  return /microsoft basic display/i.test(name);
}

/** Adapters that are not a real GPU: remote displays and software renderers. */
export function isVirtualVideoController(name: string): boolean {
  return /remote display|basic render|indirect display|parsec|virtual display|hyper-v video/i.test(
    name,
  );
}

/** One GPU from `rocm-smi`. */
export interface RocmSmiGpu {
  name: string;
  driverVersion: string | null;
  memoryTotalBytes: number | null;
}

/**
 * `rocm-smi --showproductname --showmeminfo vram --showdriverversion`: tolerant of its table
 * format, which changes between ROCm releases. Reads `GPU[n] … Card series: <name>`,
 * `GPU[n] … VRAM Total Memory (B): <bytes>` and the one `Driver version: <v>` line.
 */
export function parseRocmSmi(stdout: string): RocmSmiGpu[] {
  const byIndex = new Map<number, RocmSmiGpu>();
  let driverVersion: string | null = null;
  const row = (index: number): RocmSmiGpu => {
    let gpu = byIndex.get(index);
    if (!gpu) {
      gpu = { name: "", driverVersion: null, memoryTotalBytes: null };
      byIndex.set(index, gpu);
    }
    return gpu;
  };
  for (const line of stdout.split(/\r?\n/)) {
    const indexed = /GPU\[(\d+)\][^:]*:\s*(.*)$/.exec(line);
    if (indexed?.[1] !== undefined) {
      const gpu = row(Number(indexed[1]));
      const text = (indexed[2] ?? "").trim();
      const series = /Card series:\s*(.+)$/i.exec(text)?.[1];
      if (series) gpu.name = series.trim();
      const vram = /VRAM Total Memory \(B\):\s*(\d+)/i.exec(text)?.[1];
      if (vram) gpu.memoryTotalBytes = Number(vram);
      continue;
    }
    const driver = /Driver version:\s*(\S+)/i.exec(line)?.[1];
    if (driver) driverVersion = driver;
  }
  const gpus = [...byIndex.values()].filter((gpu) => gpu.name !== "");
  for (const gpu of gpus) gpu.driverVersion = driverVersion;
  return gpus;
}

/**
 * `system_profiler SPDisplaysDataType -json` on macOS: one entry per GPU. The Metal support
 * string is what Apple prints (`Supported, feature set macOS GPUFamily…`), the VRAM is
 * `spdisplays_vram` ("8 GB") or `spdisplays_vram_shared` ("Shared"). Apple silicon shares its
 * memory, so it is reported as unified with no separate video memory.
 */
export function parseMacDisplays(json: string): GpuDevice[] {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  const list = (value as { SPDisplaysDataType?: unknown } | null)?.SPDisplaysDataType;
  if (!Array.isArray(list)) return [];
  const devices: GpuDevice[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const name =
      (typeof row._name === "string" && row._name.trim()) ||
      (typeof row.sppci_model === "string" && row.sppci_model.trim()) ||
      "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const vendorName = typeof row.spdisplays_vendor === "string" ? row.spdisplays_vendor : "";
    const vram =
      (typeof row.spdisplays_vram === "string" && row.spdisplays_vram) ||
      (typeof row.spdisplays_vram_shared === "string" && row.spdisplays_vram_shared) ||
      null;
    const unified = /apple/i.test(vendorName) || /shared/i.test(vram ?? "");
    const metal =
      typeof row.spdisplays_metal === "string" && /supported/i.test(row.spdisplays_metal);
    devices.push({
      name,
      vendor: gpuVendorOf(`${name} ${vendorName}`),
      backends: metal ? ["metal"] : [],
      driverVersion: null,
      cudaVersion: null,
      memoryTotalBytes: unified ? null : parseMemoryBytes(vram),
      unifiedMemory: unified,
    });
  }
  return devices;
}
