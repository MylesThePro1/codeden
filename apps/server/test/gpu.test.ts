import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import { GpuProbeService, gpuDoctorRow, probeGpu } from "../src/services/gpu";
import { removeTree } from "./support/remove-tree";

const NV_QUERY =
  "nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits";
const NV_HEADER = "| NVIDIA-SMI 550.54.14   Driver Version: 550.54.14   CUDA Version: 12.4 |";
const CIM_ARGS = [
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,AdapterRAM,VideoProcessor,Status | ConvertTo-Json -Compress",
];

/** Fake CLIs: match by command suffix and exact args; unknown commands are not found. */
function fakeExec(table: Record<string, Partial<ExecResult>>, calls: string[] = []): Exec {
  return async (command, args) => {
    const key = [command, ...args].join(" ");
    calls.push(key);
    const hit = table[key];
    if (!hit) {
      return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
    }
    return {
      code: 0,
      stdout: "",
      stderr: "",
      notFound: false,
      timedOut: false,
      path: command,
      ...hit,
    };
  };
}

let dir: string | null = null;

/** A stand-in SystemRoot holding PowerShell where Windows keeps it. */
function systemRoot(): string {
  dir = mkdtempSync(join(tmpdir(), "codeden-gpu-"));
  const folder = join(dir, "System32", "WindowsPowerShell", "v1.0");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "powershell.exe"), "");
  return dir;
}

afterEach(() => {
  if (dir) removeTree(dir);
  dir = null;
});

const exists =
  (...suffixes: string[]) =>
  (path: string) =>
    suffixes.some((suffix) => path.toLowerCase().endsWith(suffix.toLowerCase()));

describe("GPU probe", () => {
  it("names an NVIDIA card on Windows with its CUDA version and backends", async () => {
    const root = systemRoot();
    const shell = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const exec = fakeExec({
      [`${shell} ${CIM_ARGS.join(" ")}`]: {
        stdout: JSON.stringify([
          {
            Name: "NVIDIA GeForce RTX 4090",
            DriverVersion: "32.0.15.5123",
            AdapterRAM: 4293918720,
            VideoProcessor: "NVIDIA GeForce RTX 4090",
            Status: "OK",
          },
          { Name: "Microsoft Basic Display Adapter", DriverVersion: "", AdapterRAM: 0 },
        ]),
      },
      [NV_QUERY]: { stdout: "NVIDIA GeForce RTX 4090, 551.23, 24564" },
      "nvidia-smi": { stdout: NV_HEADER },
    });
    const probe = await probeGpu({
      exec,
      platform: "win32",
      arch: "x64",
      env: { SystemRoot: root },
      exists: exists("vulkan-1.dll", "DirectML.dll"),
      now: () => 1_000,
    });
    expect(probe.state).toBe("gpu");
    expect(probe.platform).toBe("win32-x64");
    expect(probe.checkedAt).toBe(1_000);
    expect(probe.devices).toHaveLength(1);
    expect(probe.devices[0]).toMatchObject({
      name: "NVIDIA GeForce RTX 4090",
      vendor: "nvidia",
      cudaVersion: "12.4",
      memoryTotalBytes: 24564 * 1024 ** 2,
      unifiedMemory: false,
    });
    expect(probe.devices[0]?.backends).toEqual(["cuda", "vulkan", "directml"]);
    expect(probe.detail).toContain("CUDA 12.4");
  });

  it("says gpu-no-driver for a basic display adapter, and no-gpu for none", async () => {
    const root = systemRoot();
    const shell = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const basic = await probeGpu({
      exec: fakeExec({
        [`${shell} ${CIM_ARGS.join(" ")}`]: {
          stdout: JSON.stringify({ Name: "Microsoft Basic Display Adapter", DriverVersion: "" }),
        },
      }),
      platform: "win32",
      env: { SystemRoot: root },
      exists: () => false,
    });
    expect(basic.state).toBe("gpu-no-driver");
    expect(basic.devices).toEqual([]);

    const none = await probeGpu({
      exec: fakeExec({}),
      platform: "win32",
      env: { SystemRoot: root },
      exists: () => false,
    });
    expect(none.state).toBe("no-gpu");
    expect(none.devices).toEqual([]);
  });

  it("reads AMD cards from rocm-smi on Linux", async () => {
    const exec = fakeExec({
      "rocm-smi --showproductname --showmeminfo vram --showdriverversion": {
        stdout: [
          "GPU[0]\t\t: Card series: \t\tNavi 31 [Radeon RX 7900 XTX]",
          "GPU[0]\t\t: VRAM Total Memory (B): \t25753026560",
          "Driver version: 6.2.0",
        ].join("\n"),
      },
    });
    const probe = await probeGpu({
      exec,
      platform: "linux",
      arch: "x64",
      exists: exists("libvulkan.so.1", "/dev/dri"),
    });
    expect(probe.state).toBe("gpu");
    expect(probe.devices[0]).toMatchObject({
      name: "Navi 31 [Radeon RX 7900 XTX]",
      vendor: "amd",
      driverVersion: "6.2.0",
      memoryTotalBytes: 25753026560,
    });
    expect(probe.devices[0]?.backends).toEqual(["rocm", "vulkan"]);

    const noTool = await probeGpu({
      exec: fakeExec({}),
      platform: "linux",
      exists: exists("/dev/dri"),
    });
    expect(noTool.state).toBe("gpu-no-driver");
  });

  it("reads Apple silicon as one unified-memory Metal GPU", async () => {
    const exec = fakeExec({
      "/usr/sbin/system_profiler SPDisplaysDataType -json": {
        stdout: JSON.stringify({
          SPDisplaysDataType: [
            {
              _name: "Apple M2 Pro",
              spdisplays_vendor: "Apple",
              spdisplays_metal: "Supported, feature set macOS GPUFamily2 v1",
            },
          ],
        }),
      },
    });
    const probe = await probeGpu({
      exec,
      platform: "darwin",
      arch: "arm64",
      exists: exists("/usr/sbin/system_profiler"),
    });
    expect(probe.state).toBe("gpu");
    expect(probe.devices[0]).toMatchObject({
      name: "Apple M2 Pro",
      vendor: "apple",
      backends: ["metal"],
      unifiedMemory: true,
      memoryTotalBytes: null,
    });
  });

  it("keeps a timed-out macOS probe honest on Apple silicon", async () => {
    const probe = await probeGpu({
      exec: fakeExec({
        "system_profiler SPDisplaysDataType -json": {
          code: null,
          timedOut: true,
          stdout: "",
        },
      }),
      platform: "darwin",
      arch: "arm64",
      exists: () => false,
    });
    expect(probe.state).toBe("gpu-no-driver");
    expect(probe.detail).toContain("timed out");
  });

  it("caches the probe for a minute and refreshes on request", async () => {
    const calls: string[] = [];
    let now = 0;
    const service = new GpuProbeService({
      exec: fakeExec({}, calls),
      platform: "linux",
      exists: () => false,
      now: () => now,
    });
    const first = await service.probe();
    expect(calls.length).toBeGreaterThan(0);
    const before = calls.length;
    now = 30_000;
    expect((await service.probe()).checkedAt).toBe(first.checkedAt);
    expect(calls.length).toBe(before);
    now = 61_000;
    await service.probe();
    expect(calls.length).toBeGreaterThan(before);
    await service.probe({ refresh: true });
    expect(calls.length).toBe(before * 3);
  });

  it("writes doctor rows for each state", () => {
    const device = {
      name: "NVIDIA GeForce RTX 4090",
      vendor: "nvidia" as const,
      backends: ["cuda" as const],
      driverVersion: "551.23",
      cudaVersion: "12.4",
      memoryTotalBytes: null,
      unifiedMemory: false,
    };
    expect(
      gpuDoctorRow({
        state: "gpu",
        devices: [device],
        platform: "win32-x64",
        detail: null,
        checkedAt: 0,
      }),
    ).toEqual(["ok", "Graphics card", "NVIDIA GeForce RTX 4090 (CUDA 12.4)"]);
    expect(
      gpuDoctorRow({
        state: "gpu-no-driver",
        devices: [],
        platform: "win32-x64",
        detail: "Win32_VideoController: 1 adapters",
        checkedAt: 0,
      })[0],
    ).toBe("!!");
    expect(
      gpuDoctorRow({
        state: "no-gpu",
        devices: [],
        platform: "linux-x64",
        detail: null,
        checkedAt: 0,
      })[0],
    ).toBe("--");
  });
});
