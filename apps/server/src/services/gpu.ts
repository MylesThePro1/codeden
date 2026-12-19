import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type GpuBackend,
  type GpuDevice,
  type GpuProbe,
  type GpuVendor,
  gpuVendorOf,
  isBasicDisplayAdapter,
  isVirtualVideoController,
  parseMacDisplays,
  parseNvidiaSmi,
  parseNvidiaSmiCudaVersion,
  parseRocmSmi,
  parseWindowsVideoControllers,
} from "@codeden/contracts";
import { powershell } from "@codeden/providers";
import { type Exec, runTool } from "./exec";

/**
 * Bounded probes for this machine's graphics adapters, so CodeDen can say where its local
 * engines can accelerate and where they can't. Nothing here installs a driver, a CUDA library
 * or a runtime: a missing tool is a named state, never an error. `docs/gpu.md` holds the
 * matrix of which engine uses which backend.
 */

/** Ceilings, not waits: a slow driver query is cut off, never retried in a loop. */
export const GPU_PROBE_TIMEOUTS = {
  /** nvidia-smi, rocm-smi. */
  tool: 3_000,
  /** PowerShell's Win32_VideoController query. */
  controller: 8_000,
  /** system_profiler can take seconds on macOS. */
  display: 10_000,
} as const;

export interface GpuProbeDeps {
  exec?: Exec;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** File existence, injectable so a probe test needs no real Vulkan loader. */
  exists?: (path: string) => boolean;
}

/** The Vulkan loader's folders on Linux (the same convention local Whisper checks). */
const LINUX_LIB_DIRS = [
  "/usr/lib/x86_64-linux-gnu",
  "/usr/lib/aarch64-linux-gnu",
  "/usr/lib64",
  "/usr/lib",
  "/lib64",
  "/lib",
];

const NV_QUERY = ["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits"];

const CIM_QUERY =
  "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,AdapterRAM,VideoProcessor,Status | ConvertTo-Json -Compress";

interface BackendCaps {
  cuda: string | null;
  rocm: boolean;
  metal: boolean;
  vulkan: boolean;
  directml: boolean;
}

/** The backends one adapter can use here, best first. */
function backendsFor(vendor: GpuVendor, caps: BackendCaps): GpuBackend[] {
  const backends: GpuBackend[] = [];
  if (vendor === "nvidia" && caps.cuda) backends.push("cuda");
  if (vendor === "amd" && caps.rocm) backends.push("rocm");
  if (vendor === "apple" && caps.metal) backends.push("metal");
  if (caps.vulkan) backends.push("vulkan");
  if (caps.directml) backends.push("directml");
  return backends;
}

/** A short detail line, capped to the contract's limit. */
function detailOf(notes: string[]): string | null {
  if (notes.length === 0) return null;
  return notes.join("; ").slice(0, 480);
}

function stateOf(devices: GpuDevice[], adapterWithoutDriver: boolean): GpuProbe["state"] {
  if (devices.some((d) => d.driverVersion !== null || d.backends.length > 0)) return "gpu";
  if (devices.length > 0 || adapterWithoutDriver) return "gpu-no-driver";
  return "no-gpu";
}

/** Probe this machine. Every command is bounded; an absent tool is a note, not a failure. */
export async function probeGpu(deps: GpuProbeDeps = {}): Promise<GpuProbe> {
  const exec = deps.exec ?? runTool;
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const now = deps.now ?? (() => Date.now());
  const base = { platform: `${platform}-${arch}`, checkedAt: now() };
  if (platform === "win32") return probeWindows({ exec, env, exists, base });
  if (platform === "linux") return probeLinux({ exec, exists, base });
  if (platform === "darwin") return probeMac({ exec, arch, exists, base });
  return { ...base, state: "no-gpu", devices: [], detail: "No graphics probe for this platform" };
}

interface ProbeBase {
  platform: string;
  checkedAt: number;
}

async function probeWindows(ctx: {
  exec: Exec;
  env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean;
  base: ProbeBase;
}): Promise<GpuProbe> {
  const { exec, env, exists, base } = ctx;
  const notes: string[] = [];
  const systemRoot = env.SystemRoot ?? "C:\\Windows";
  const vulkan = exists(join(systemRoot, "System32", "vulkan-1.dll"));
  const directml =
    exists(join(systemRoot, "System32", "DirectML.dll")) ||
    exists(join(systemRoot, "System32", "directml.dll"));

  let shell: string | null = null;
  try {
    shell = powershell(env);
  } catch {
    notes.push("PowerShell: not found");
  }
  const [controllers, nvidiaQuery, nvidiaHeader] = await Promise.all([
    shell
      ? exec(shell, ["-NoProfile", "-NonInteractive", "-Command", CIM_QUERY], {
          timeoutMs: GPU_PROBE_TIMEOUTS.controller,
        })
      : Promise.resolve(null),
    exec("nvidia-smi", NV_QUERY, { timeoutMs: GPU_PROBE_TIMEOUTS.tool }),
    exec("nvidia-smi", [], { timeoutMs: GPU_PROBE_TIMEOUTS.tool }),
  ]);

  const listed = controllers ? parseWindowsVideoControllers(controllers.stdout) : [];
  if (controllers && !controllers.notFound)
    notes.push(`Win32_VideoController: ${listed.length} adapters`);
  const cuda = nvidiaHeader.code === 0 ? parseNvidiaSmiCudaVersion(nvidiaHeader.stdout) : null;
  const smi = nvidiaQuery.code === 0 ? parseNvidiaSmi(nvidiaQuery.stdout) : [];
  if (smi.length > 0) notes.push(`nvidia-smi: ${smi.length} cards${cuda ? ` (CUDA ${cuda})` : ""}`);
  if (vulkan) notes.push("Vulkan loader");
  if (directml) notes.push("DirectML");

  const devices: GpuDevice[] = [];
  let adapterWithoutDriver = false;
  for (const controller of listed) {
    if (isVirtualVideoController(controller.name)) continue;
    if (isBasicDisplayAdapter(controller.name)) {
      adapterWithoutDriver = true;
      continue;
    }
    const vendor = gpuVendorOf(controller.name);
    const fromSmi = smi.find((s) => s.name.toLowerCase() === controller.name.toLowerCase());
    devices.push({
      name: controller.name,
      vendor,
      backends: backendsFor(vendor, {
        cuda,
        rocm: false,
        metal: false,
        vulkan,
        directml,
      }),
      driverVersion: controller.driverVersion ?? fromSmi?.driverVersion ?? null,
      cudaVersion: vendor === "nvidia" ? cuda : null,
      memoryTotalBytes: fromSmi?.memoryTotalBytes ?? controller.memoryTotalBytes,
      unifiedMemory: false,
    });
  }
  // A card nvidia-smi sees but the CIM class didn't list (rare), kept so it isn't lost.
  for (const card of smi) {
    if (devices.some((d) => d.name.toLowerCase() === card.name.toLowerCase())) continue;
    devices.push({
      name: card.name,
      vendor: "nvidia",
      backends: backendsFor("nvidia", { cuda, rocm: false, metal: false, vulkan, directml }),
      driverVersion: card.driverVersion,
      cudaVersion: cuda,
      memoryTotalBytes: card.memoryTotalBytes,
      unifiedMemory: false,
    });
  }
  if (listed.length === 0 && smi.length === 0 && !controllers?.timedOut) {
    notes.push("no adapter answered");
  }
  return {
    ...base,
    state: stateOf(devices, adapterWithoutDriver),
    devices,
    detail: detailOf(notes),
  };
}

async function probeLinux(ctx: {
  exec: Exec;
  exists: (path: string) => boolean;
  base: ProbeBase;
}): Promise<GpuProbe> {
  const { exec, exists, base } = ctx;
  const notes: string[] = [];
  const vulkan = LINUX_LIB_DIRS.some((dir) => exists(join(dir, "libvulkan.so.1")));
  const drm = exists("/dev/dri") || exists("/proc/driver/nvidia");
  const [nvidiaQuery, nvidiaHeader, rocm] = await Promise.all([
    exec("nvidia-smi", NV_QUERY, { timeoutMs: GPU_PROBE_TIMEOUTS.tool }),
    exec("nvidia-smi", [], { timeoutMs: GPU_PROBE_TIMEOUTS.tool }),
    exec("rocm-smi", ["--showproductname", "--showmeminfo", "vram", "--showdriverversion"], {
      timeoutMs: GPU_PROBE_TIMEOUTS.tool,
    }),
  ]);
  const cuda = nvidiaHeader.code === 0 ? parseNvidiaSmiCudaVersion(nvidiaHeader.stdout) : null;
  const smi = nvidiaQuery.code === 0 ? parseNvidiaSmi(nvidiaQuery.stdout) : [];
  const rocmGpus = rocm.code === 0 ? parseRocmSmi(rocm.stdout) : [];
  if (smi.length > 0) notes.push(`nvidia-smi: ${smi.length} cards${cuda ? ` (CUDA ${cuda})` : ""}`);
  if (rocmGpus.length > 0) notes.push(`rocm-smi: ${rocmGpus.length} cards`);
  if (vulkan) notes.push("Vulkan loader");
  if (drm && smi.length === 0 && rocmGpus.length === 0)
    notes.push("/dev/dri without a compute tool");

  const devices: GpuDevice[] = [
    ...smi.map((card) => ({
      name: card.name,
      vendor: "nvidia" as const,
      backends: backendsFor("nvidia", { cuda, rocm: false, metal: false, vulkan, directml: false }),
      driverVersion: card.driverVersion,
      cudaVersion: cuda,
      memoryTotalBytes: card.memoryTotalBytes,
      unifiedMemory: false,
    })),
    ...rocmGpus.map((card) => ({
      name: card.name,
      vendor: "amd" as const,
      backends: backendsFor("amd", {
        cuda: null,
        rocm: true,
        metal: false,
        vulkan,
        directml: false,
      }),
      driverVersion: card.driverVersion,
      cudaVersion: null,
      memoryTotalBytes: card.memoryTotalBytes,
      unifiedMemory: false,
    })),
  ];
  return { ...base, state: stateOf(devices, drm), devices, detail: detailOf(notes) };
}

async function probeMac(ctx: {
  exec: Exec;
  arch: string;
  exists: (path: string) => boolean;
  base: ProbeBase;
}): Promise<GpuProbe> {
  const { exec, arch, exists, base } = ctx;
  const command = exists("/usr/sbin/system_profiler")
    ? "/usr/sbin/system_profiler"
    : "system_profiler";
  const profiler = await exec(command, ["SPDisplaysDataType", "-json"], {
    timeoutMs: GPU_PROBE_TIMEOUTS.display,
  });
  const devices = profiler.code === 0 ? parseMacDisplays(profiler.stdout) : [];
  const notes = [
    profiler.timedOut
      ? "system_profiler timed out"
      : devices.length > 0
        ? `system_profiler: ${devices.length} GPUs`
        : "system_profiler listed no GPU",
  ];
  // Apple silicon always has a Metal GPU; without the profiler's answer it is unnamed.
  const adapterWithoutDriver = profiler.timedOut && arch === "arm64";
  return {
    ...base,
    state: stateOf(devices, adapterWithoutDriver),
    devices,
    detail: detailOf(notes),
  };
}

/** Most probes are cheap but a driver query can hang, so the answer is kept for a minute. */
const CACHE_MS = 60_000;

/** Caches the probe (one in flight at a time), like the toolchain services do per project. */
export class GpuProbeService {
  private cached: { probe: GpuProbe; at: number } | null = null;
  private inflight: Promise<GpuProbe> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: GpuProbeDeps = {}) {
    this.now = deps.now ?? (() => Date.now());
  }

  async probe(opts: { refresh?: boolean } = {}): Promise<GpuProbe> {
    if (!opts.refresh && this.cached && this.now() - this.cached.at < CACHE_MS) {
      return this.cached.probe;
    }
    this.inflight ??= probeGpu(this.deps)
      .then((probe) => {
        this.cached = { probe, at: this.now() };
        return probe;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }
}

/** One `codeden doctor` row for a probe: mark, label, detail. */
export function gpuDoctorRow(probe: GpuProbe): [string, string, string] {
  const names = probe.devices.map((d) => d.name).join(", ");
  const cuda = probe.devices.find((d) => d.cudaVersion)?.cudaVersion;
  if (probe.state === "gpu") {
    return ["ok", "Graphics card", `${names}${cuda ? ` (CUDA ${cuda})` : ""}`];
  }
  if (probe.state === "gpu-no-driver") {
    return [
      "!!",
      "Graphics card",
      `an adapter was found but no usable driver answered${probe.detail ? ` (${probe.detail})` : ""}`,
    ];
  }
  return ["--", "Graphics card", "none detected; every local engine runs on the CPU"];
}
