import { z } from "zod";

/**
 * The distro families the Linux toolchain matrix names, plus `unknown`. `debian` also covers
 * Ubuntu and its derivatives (dpkg/apt); `fedora` covers RHEL-family distros that use dnf.
 */
export const LinuxFamily = z.enum([
  "debian",
  "fedora",
  "arch",
  "opensuse",
  "alpine",
  "nixos",
  "unknown",
]);
export type LinuxFamily = z.infer<typeof LinuxFamily>;

/**
 * What one bounded probe found:
 * - `ok`: the tool answered;
 * - `missing`: it is not installed (or the host file is absent);
 * - `wrong-version`: installed, but older than what the feature needs;
 * - `not-running`: installed, but its service or session is not up (a stopped Docker
 *   daemon, a headless session);
 * - `skipped`: the host is not Linux, so the probe was not run.
 */
export const LinuxProbeState = z.enum(["ok", "missing", "wrong-version", "not-running", "skipped"]);
export type LinuxProbeState = z.infer<typeof LinuxProbeState>;

/** The pipeline stage a probe feeds: the brief's matrix stages plus part 2's areas. */
export const LinuxProbeGroup = z.enum([
  "build",
  "test",
  "packaging",
  "containers",
  "cross-compile",
  "gui",
  "runtime",
  "observability",
  "session",
  "tui",
  "sandboxing",
  "system",
  "i18n",
  "accessibility",
  "release",
  "virtualization",
]);
export type LinuxProbeGroup = z.infer<typeof LinuxProbeGroup>;

/** One bounded finding, with a stable id the UI and tests can switch on. */
export const LinuxProbe = z.object({
  /** Stable id (`gcc`, `docker`, `gtk4`, `landlock`, ...). */
  id: z.string().min(1).max(60),
  group: LinuxProbeGroup,
  state: LinuxProbeState,
  /** The version the probe printed, or null. */
  version: z.string().max(100).nullable(),
  /** One line: what was found, or why it is missing. */
  detail: z.string().min(1).max(500),
});
export type LinuxProbe = z.infer<typeof LinuxProbe>;

/** The host distro, as `/etc/os-release` describes it. */
export const LinuxDistroProbe = z.object({
  family: LinuxFamily,
  /** os-release `ID` (`ubuntu`, `fedora`, ...), or null when unreadable. */
  id: z.string().max(60).nullable(),
  /** os-release `PRETTY_NAME`. */
  name: z.string().max(200).nullable(),
  /** os-release `VERSION_ID`. */
  version: z.string().max(60).nullable(),
});
export type LinuxDistroProbe = z.infer<typeof LinuxDistroProbe>;

/** The distro's package manager, as found. It is only ever asked for its version. */
export const LinuxPackageManagerProbe = z.object({
  name: z.enum(["apt", "dnf", "pacman", "zypper", "apk", "nix", "unknown"]),
  /** The executable that answered (`apt-get`, `dnf`, ...), or null when none did. */
  command: z.string().max(60).nullable(),
  version: z.string().max(100).nullable(),
});
export type LinuxPackageManagerProbe = z.infer<typeof LinuxPackageManagerProbe>;

/**
 * The overall verdict for a project's Linux pipeline:
 * - `ready`: a Linux host, a known distro, a package manager and a C toolchain with make;
 * - `partial`: a Linux host, but something in that core is missing;
 * - `unavailable`: the host is not Linux, so nothing was probed.
 */
export const LinuxPipelineState = z.enum(["ready", "partial", "unavailable"]);
export type LinuxPipelineState = z.infer<typeof LinuxPipelineState>;

/** Named findings behind the verdict, with a human detail. Codes are stable. */
export const LinuxToolchainReasonCode = z.enum([
  "host-not-linux",
  "distro-unknown",
  "package-manager-missing",
  "build-tool-missing",
  "kernel-too-old",
  "io-uring-disabled",
  "ebpf-unavailable",
  "packaging-tool-missing",
  "container-runtime-not-running",
  "gui-toolkit-missing",
  "session-not-running",
  "sandbox-unavailable",
]);
export type LinuxToolchainReasonCode = z.infer<typeof LinuxToolchainReasonCode>;

export const LinuxToolchainReason = z.object({
  code: LinuxToolchainReasonCode,
  /** One line, e.g. `debian/control needs dpkg-deb, which is not installed`. */
  detail: z.string().min(1).max(500),
});
export type LinuxToolchainReason = z.infer<typeof LinuxToolchainReason>;

/** One project-artifact signal: a toolkit or framework the project's own files name. */
export const LinuxProjectSignal = z.object({
  /** Stable id (`gtk4`, `qt6`, `slint`, `ratatui`, `gettext`, ...). */
  id: z.string().min(1).max(60),
  /** The file the evidence came from, relative to the project. */
  file: z.string().min(1).max(200),
  /** The matched token (`gtk4 = "0.9"`, `find_package(Qt6 ...)`, `msgid`). */
  evidence: z.string().min(1).max(200),
});
export type LinuxProjectSignal = z.infer<typeof LinuxProjectSignal>;

/**
 * One project's Linux toolchain report: the host distro and package manager, what each
 * bounded probe saw, the project's own packaging/build markers and toolkit signals, and the
 * verdict with named reasons. Probes never install, download or create anything, and the
 * report is cached per project folder until refreshed.
 */
export const LinuxToolchainReport = z.object({
  projectId: z.string(),
  projectName: z.string(),
  /** The project folder that was probed. */
  dir: z.string(),
  /** `linux` when `/etc/os-release` could be read; `other` otherwise (nothing is probed). */
  host: z.enum(["linux", "other"]),
  /** `uname -r`, or null. */
  kernel: z.string().max(200).nullable(),
  distro: LinuxDistroProbe,
  packageManager: LinuxPackageManagerProbe,
  /** Build, packaging and CI markers found in the project folder. */
  projectMarkers: z.array(z.string().max(200)),
  /** GUI/TUI/i18n/io_uring/eBPF toolkits the project's manifests name. */
  signals: z.array(LinuxProjectSignal),
  probes: z.array(LinuxProbe),
  linuxPipeline: LinuxPipelineState,
  reasons: z.array(LinuxToolchainReason),
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether this answer came from the cache rather than fresh probes. */
  cached: z.boolean(),
});
export type LinuxToolchainReport = z.infer<typeof LinuxToolchainReport>;

/** `GET /api/toolchain/linux`: one report per project (or the one asked for). */
export const LinuxToolchainResponse = z.object({
  reports: z.array(LinuxToolchainReport),
});
export type LinuxToolchainResponse = z.infer<typeof LinuxToolchainResponse>;

/** A kernel version as `[major, minor, patch?]` (the patch is 0 when a release omits it). */
export type KernelVersion = [number, number, number?];

/** io_uring arrived in Linux 5.1. */
export const LINUX_IO_URING_MIN_KERNEL: KernelVersion = [5, 1];
/** Landlock arrived in Linux 5.13 (its ABI is queried at runtime, per the kernel doc). */
export const LINUX_LANDLOCK_MIN_KERNEL: KernelVersion = [5, 13];

/** Parse `uname -r` (`6.12.0-15-generic`) into `[6, 12, 0]`; null when unparseable. */
export function parseKernelVersion(release: string): KernelVersion | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(release.trim());
  if (!match?.[1] || !match[2]) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/** Whether a kernel release is at least `min`; null when the release is unparseable. */
export function kernelAtLeast(release: string, min: KernelVersion): boolean | null {
  const version = parseKernelVersion(release);
  if (!version) return null;
  for (let i = 0; i < 3; i++) {
    const got = version[i] ?? 0;
    const want = min[i] ?? 0;
    if (got !== want) return got > want;
  }
  return true;
}

/** The fields of `/etc/os-release` that detection uses. */
export interface OsRelease {
  id: string | null;
  name: string | null;
  version: string | null;
  like: string[];
}

/**
 * Parse an os-release file (`KEY=value`, quotes optional, comments with `#`). The format is
 * shared by /etc/os-release and /usr/lib/os-release, so callers pass either.
 */
export function parseOsRelease(text: string): OsRelease {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    fields.set(match[1], match[2].replace(/^(["'])(.*)\1$/, "$2"));
  }
  return {
    id: fields.get("ID") ?? null,
    name: fields.get("PRETTY_NAME") ?? null,
    version: fields.get("VERSION_ID") ?? null,
    like: (fields.get("ID_LIKE") ?? "").split(/\s+/).filter(Boolean),
  };
}

/** Map an os-release `ID`/`ID_LIKE` to a matrix family (`ubuntu` is `debian`, `rhel` is `fedora`). */
export function linuxFamily(id: string | null, like: string[] = []): LinuxFamily {
  const tokens = [id, ...like]
    .filter((token): token is string => typeof token === "string" && token.length > 0)
    .map((token) => token.toLowerCase());
  for (const token of tokens) {
    if (token === "debian" || token === "ubuntu") return "debian";
    if (
      token === "fedora" ||
      token === "rhel" ||
      token === "centos" ||
      token === "rocky" ||
      token === "alma"
    ) {
      return "fedora";
    }
    if (token === "arch" || token === "manjaro") return "arch";
    if (token === "opensuse" || token === "suse" || token.startsWith("opensuse-")) {
      return "opensuse";
    }
    if (token === "alpine") return "alpine";
    if (token === "nixos") return "nixos";
  }
  return "unknown";
}

/** The first version-like token in a tool's output (`gcc (Ubuntu 15.2.0-4) 15.2.0` -> `15.2.0`). */
export function firstVersion(output: string): string | null {
  return /\d+\.\d+(?:\.\d+)?/.exec(output)?.[0] ?? null;
}

/**
 * Parse `/proc/self/status`'s `CapEff` hex mask (or any capability bitmask) into the set
 * capability numbers. For the eBPF row: CAP_BPF is 39, CAP_PERFMON is 38, CAP_SYS_ADMIN 21.
 */
export function parseCapabilityMask(hex: string): number[] {
  const value = BigInt(`0x${hex.trim() || "0"}`);
  const caps: number[] = [];
  for (let bit = 0; bit < 64; bit++) {
    if ((value >> BigInt(bit)) & 1n) caps.push(bit);
  }
  return caps;
}
