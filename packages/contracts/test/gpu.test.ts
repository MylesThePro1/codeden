import { describe, expect, it } from "vitest";
import {
  GpuProbe,
  gpuVendorOf,
  parseMacDisplays,
  parseMemoryBytes,
  parseNvidiaSmi,
  parseNvidiaSmiCudaVersion,
  parseRocmSmi,
  parseWindowsVideoControllers,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

describe("GPU probe contracts", () => {
  it("round-trips a probe", () => {
    const probe = roundTrip(GpuProbe, {
      state: "gpu",
      devices: [
        {
          name: "NVIDIA GeForce RTX 4090",
          vendor: "nvidia",
          backends: ["cuda", "vulkan"],
          driverVersion: "551.23",
          cudaVersion: "12.4",
          memoryTotalBytes: 25757220864,
          unifiedMemory: false,
        },
      ],
      platform: "win32-x64",
      detail: "nvidia-smi: 1 card (CUDA 12.4)",
      checkedAt: 1_700_000_000_000,
    });
    expect(probe.devices[0]?.cudaVersion).toBe("12.4");
  });

  it("reads nvidia-smi's query and its CUDA header", () => {
    expect(
      parseNvidiaSmi(
        "NVIDIA GeForce RTX 4090, 551.23, 24564\r\nNVIDIA GeForce RTX 3050 Ti Laptop GPU, 617.42, 4096\r\n",
      ),
    ).toEqual([
      {
        name: "NVIDIA GeForce RTX 4090",
        driverVersion: "551.23",
        memoryTotalBytes: 24564 * 1024 ** 2,
      },
      {
        name: "NVIDIA GeForce RTX 3050 Ti Laptop GPU",
        driverVersion: "617.42",
        memoryTotalBytes: 4096 * 1024 ** 2,
      },
    ]);
    expect(parseNvidiaSmi("NVIDIA GeForce RTX 4090, [N/A], [N/A]")[0]).toEqual({
      name: "NVIDIA GeForce RTX 4090",
      driverVersion: null,
      memoryTotalBytes: null,
    });
    expect(parseNvidiaSmi("")).toEqual([]);
    expect(
      parseNvidiaSmiCudaVersion(
        "| NVIDIA-SMI 550.54.14   Driver Version: 550.54.14   CUDA Version: 12.4 |",
      ),
    ).toBe("12.4");
    expect(
      parseNvidiaSmiCudaVersion(
        "| NVIDIA-SMI 617.42  KMD Version: 617.42  CUDA UMD Version: 13.4 |",
      ),
    ).toBe("13.4");
    expect(parseNvidiaSmiCudaVersion("no header")).toBeNull();
  });

  it("reads Windows video controllers, one or many", () => {
    const array = JSON.stringify([
      {
        Name: "NVIDIA GeForce RTX 3050 Ti Laptop GPU",
        DriverVersion: "32.0.16.1742",
        AdapterRAM: 4293918720,
        VideoProcessor: "NVIDIA GeForce RTX 3050 Ti Laptop GPU",
        Status: "OK",
      },
      { Name: "Microsoft Basic Display Adapter", DriverVersion: "", AdapterRAM: 0 },
    ]);
    expect(parseWindowsVideoControllers(array)).toEqual([
      {
        name: "NVIDIA GeForce RTX 3050 Ti Laptop GPU",
        driverVersion: "32.0.16.1742",
        memoryTotalBytes: 4293918720,
      },
      { name: "Microsoft Basic Display Adapter", driverVersion: null, memoryTotalBytes: null },
    ]);
    expect(
      parseWindowsVideoControllers(
        JSON.stringify({
          Name: "Intel(R) UHD Graphics",
          DriverVersion: "30.0.101.1340",
          AdapterRAM: -1,
        }),
      ),
    ).toEqual([
      { name: "Intel(R) UHD Graphics", driverVersion: "30.0.101.1340", memoryTotalBytes: null },
    ]);
    expect(parseWindowsVideoControllers("not json")).toEqual([]);
    expect(parseWindowsVideoControllers("null")).toEqual([]);
  });

  it("reads rocm-smi's table", () => {
    const output = [
      "======================= ROCm System Management Interface =======================",
      "================================= Product Info =================================",
      "GPU[0]\t\t: Card series: \t\tNavi 31 [Radeon RX 7900 XTX]",
      "GPU[0]\t\t: Card vendor: \t\tAdvanced Micro Devices, Inc. [AMD/ATI]",
      "GPU[0]\t\t: VRAM Total Memory (B): \t25753026560",
      "Driver version: 6.2.0",
      "GPU[1]\t\t: Card series: \t\tNavi 33 [Radeon RX 7600]",
      "=================================================================================",
    ].join("\n");
    expect(parseRocmSmi(output)).toEqual([
      {
        name: "Navi 31 [Radeon RX 7900 XTX]",
        driverVersion: "6.2.0",
        memoryTotalBytes: 25753026560,
      },
      { name: "Navi 33 [Radeon RX 7600]", driverVersion: "6.2.0", memoryTotalBytes: null },
    ]);
    expect(parseRocmSmi("no devices")).toEqual([]);
  });

  it("reads macOS displays as Metal devices, unified on Apple silicon", () => {
    const apple = JSON.stringify({
      SPDisplaysDataType: [
        {
          _name: "Apple M2 Pro",
          spdisplays_vendor: "Apple",
          spdisplays_metal: "Supported, feature set macOS GPUFamily2 v1",
          spdisplays_ndrvs: [{ _name: "Color LCD" }],
        },
      ],
    });
    expect(parseMacDisplays(apple)).toEqual([
      {
        name: "Apple M2 Pro",
        vendor: "apple",
        backends: ["metal"],
        driverVersion: null,
        cudaVersion: null,
        memoryTotalBytes: null,
        unifiedMemory: true,
      },
    ]);
    const intel = JSON.stringify({
      SPDisplaysDataType: [
        {
          _name: "Intel Iris Plus Graphics",
          spdisplays_vendor: "Intel",
          spdisplays_vram: "1536 MB",
        },
      ],
    });
    expect(parseMacDisplays(intel)[0]).toMatchObject({
      vendor: "intel",
      backends: [],
      memoryTotalBytes: 1536 * 1024 ** 2,
      unifiedMemory: false,
    });
    expect(parseMacDisplays("{}")).toEqual([]);
    expect(parseMacDisplays("not json")).toEqual([]);
  });

  it("reads sizes and vendors", () => {
    expect(parseMemoryBytes("4096 MiB")).toBe(4096 * 1024 ** 2);
    expect(parseMemoryBytes("8 GB")).toBe(8 * 1024 ** 3);
    expect(parseMemoryBytes("512 MB")).toBe(512 * 1024 ** 2);
    expect(parseMemoryBytes("Shared")).toBeNull();
    expect(parseMemoryBytes(null)).toBeNull();
    expect(gpuVendorOf("NVIDIA GeForce RTX 4090")).toBe("nvidia");
    expect(gpuVendorOf("AMD Radeon RX 7900 XTX")).toBe("amd");
    expect(gpuVendorOf("Intel(R) UHD Graphics")).toBe("intel");
    expect(gpuVendorOf("Apple M2")).toBe("apple");
    expect(gpuVendorOf("Qualcomm Adreno 740")).toBe("qualcomm");
    expect(gpuVendorOf("Microsoft Basic Display Adapter")).toBe("microsoft");
    expect(gpuVendorOf("Something Else")).toBe("other");
  });
});
