import { describe, expect, it } from "vitest";
import {
  firstVersion,
  kernelAtLeast,
  LinuxToolchainReport,
  LinuxToolchainResponse,
  linuxFamily,
  parseCapabilityMask,
  parseKernelVersion,
  parseOsRelease,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const OS_RELEASE = `NAME="Ubuntu"
VERSION="26.04 LTS (Resolute Raccoon)"
ID=ubuntu
ID_LIKE=debian
PRETTY_NAME="Ubuntu 26.04 LTS"
VERSION_ID="26.04"
HOME_URL="https://www.ubuntu.com/"
`;

describe("Linux toolchain contracts", () => {
  it("parses os-release fields and maps them to a family", () => {
    const release = parseOsRelease(OS_RELEASE);
    expect(release).toEqual({
      id: "ubuntu",
      name: "Ubuntu 26.04 LTS",
      version: "26.04",
      like: ["debian"],
    });
    expect(linuxFamily(release.id, release.like)).toBe("debian");
    expect(parseOsRelease("ID=fedora\nVERSION_ID=43\n")).toMatchObject({
      id: "fedora",
      name: null,
      version: "43",
      like: [],
    });
    // Comments, blank lines and single quotes are ignored.
    expect(parseOsRelease("# x\n\nID='nixos'\nID_LIKE=\"\"\n").id).toBe("nixos");
  });

  it("maps every matrix distro, and derivatives through ID_LIKE", () => {
    expect(linuxFamily("debian")).toBe("debian");
    expect(linuxFamily("fedora")).toBe("fedora");
    expect(linuxFamily("arch")).toBe("arch");
    expect(linuxFamily("opensuse-tumbleweed")).toBe("opensuse");
    expect(linuxFamily("alpine")).toBe("alpine");
    expect(linuxFamily("nixos")).toBe("nixos");
    expect(linuxFamily("linuxmint", ["ubuntu", "debian"])).toBe("debian");
    expect(linuxFamily("rhel", ["fedora"])).toBe("fedora");
    expect(linuxFamily("manjaro")).toBe("arch");
    expect(linuxFamily(null)).toBe("unknown");
    expect(linuxFamily("gentoo")).toBe("unknown");
  });

  it("compares kernel releases", () => {
    expect(parseKernelVersion("6.12.0-15-generic")).toEqual([6, 12, 0]);
    expect(parseKernelVersion("5.10")).toEqual([5, 10, 0]);
    expect(parseKernelVersion("wsl2")).toBeNull();
    expect(kernelAtLeast("6.12.0-15-generic", [5, 13])).toBe(true);
    expect(kernelAtLeast("5.4.0-200", [5, 13])).toBe(false);
    expect(kernelAtLeast("5.13", [5, 13])).toBe(true);
    expect(kernelAtLeast("nope", [5, 13])).toBeNull();
  });

  it("reads the first version-like token", () => {
    expect(firstVersion("gcc (Ubuntu 15.2.0-4) 15.2.0")).toBe("15.2.0");
    expect(firstVersion("Docker version 28.5.1, build x")).toBe("28.5.1");
    expect(firstVersion("no numbers here")).toBeNull();
  });

  it("parses a capability mask into its set bits", () => {
    expect(parseCapabilityMask("000000c000000000")).toEqual([38, 39]);
    expect(parseCapabilityMask("1")).toEqual([0]);
    expect(parseCapabilityMask("")).toEqual([]);
    // CAP_NET_BIND_SERVICE (10) and CAP_SYS_ADMIN (21) are set in a typical root mask.
    expect(parseCapabilityMask("0000000000200400")).toEqual([10, 21]);
  });

  it("round-trips a report and its response", () => {
    const report = {
      projectId: "p1",
      projectName: "Imperium",
      dir: "/work/imperium",
      host: "linux" as const,
      kernel: "6.12.0-15-generic",
      distro: {
        family: "debian" as const,
        id: "ubuntu",
        name: "Ubuntu 26.04 LTS",
        version: "26.04",
      },
      packageManager: { name: "apt" as const, command: "apt-get", version: "3.0.3" },
      projectMarkers: ["CMakeLists.txt", "debian/control"],
      signals: [
        {
          id: "gtk4",
          file: "Cargo.toml",
          evidence: 'gtk4 = "0.9"',
        },
      ],
      probes: [
        {
          id: "gcc",
          group: "build" as const,
          state: "ok" as const,
          version: "15.2.0",
          detail: "gcc 15.2.0",
        },
        {
          id: "snapcraft",
          group: "packaging" as const,
          state: "missing" as const,
          version: null,
          detail: "snapcraft is not installed",
        },
      ],
      linuxPipeline: "ready" as const,
      reasons: [
        { code: "packaging-tool-missing" as const, detail: "snapcraft.yaml needs snapcraft" },
      ],
      checkedAt: 1_000,
      cached: false,
    };
    expect(roundTrip(LinuxToolchainReport, report)).toEqual(report);
    expect(roundTrip(LinuxToolchainResponse, { reports: [report] }).reports).toHaveLength(1);
    expect(LinuxToolchainReport.safeParse({ ...report, linuxPipeline: "done" }).success).toBe(
      false,
    );
    expect(
      LinuxToolchainReport.safeParse({
        ...report,
        probes: [{ id: "gcc", group: "build", state: "broken", version: null, detail: "x" }],
      }).success,
    ).toBe(false);
    expect(
      LinuxToolchainReport.safeParse({
        ...report,
        reasons: [{ code: "made-up", detail: "x" }],
      }).success,
    ).toBe(false);
  });
});
