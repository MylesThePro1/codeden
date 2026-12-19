import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  firstVersion,
  type KernelVersion,
  kernelAtLeast,
  LINUX_IO_URING_MIN_KERNEL,
  LINUX_LANDLOCK_MIN_KERNEL,
  type LinuxDistroProbe,
  type LinuxFamily,
  type LinuxPackageManagerProbe,
  type LinuxPipelineState,
  type LinuxProbe,
  type LinuxProbeGroup,
  type LinuxProbeState,
  type LinuxToolchainReason,
  type LinuxToolchainReport,
  linuxFamily,
  parseOsRelease,
} from "@codeden/contracts";
import type { Exec } from "../exec";

/** A bounded version probe: a hanging tool never stalls the settings page. */
const TOOL_TIMEOUT_MS = 5_000;
/** A bounded daemon check (`docker info`). */
const DAEMON_TIMEOUT_MS = 5_000;

/** The package manager each matrix family uses. */
const PACKAGE_MANAGERS: Partial<
  Record<
    LinuxFamily,
    { name: "apt" | "dnf" | "pacman" | "zypper" | "apk" | "nix"; command: string }
  >
> = {
  debian: { name: "apt", command: "apt-get" },
  fedora: { name: "dnf", command: "dnf" },
  arch: { name: "pacman", command: "pacman" },
  opensuse: { name: "zypper", command: "zypper" },
  alpine: { name: "apk", command: "apk" },
  nixos: { name: "nix", command: "nix" },
};

/** Project markers detection reads, and the packaging tool each one needs. */
const PROJECT_MARKERS: { path: string; packaging?: { format: string; tool: string } }[] = [
  { path: "CMakeLists.txt" },
  { path: "meson.build" },
  { path: "Makefile" },
  { path: "Cargo.toml" },
  { path: "go.mod" },
  { path: "flake.nix" },
  { path: "Dockerfile" },
  { path: "compose.yaml" },
  { path: "docker-compose.yml" },
  { path: ".github/workflows" },
  { path: "debian/control", packaging: { format: "deb", tool: "dpkg-deb" } },
  { path: "PKGBUILD", packaging: { format: "pacman", tool: "makepkg" } },
  { path: "snapcraft.yaml", packaging: { format: "snap", tool: "snapcraft" } },
  { path: "snap/snapcraft.yaml", packaging: { format: "snap", tool: "snapcraft" } },
  { path: "AppImageBuilder.yml", packaging: { format: "AppImage", tool: "appimagetool" } },
  { path: ".appimage-builder.yml", packaging: { format: "AppImage", tool: "appimagetool" } },
];

interface ProbeSpec {
  id: string;
  group: LinuxProbeGroup;
  command: string;
  args: string[];
  /** A non-zero exit means "not installed" (pkg-config for a missing module), not "not running". */
  missingOnError?: boolean;
}

/** The version probes, in report order. Each is one bounded exec of a tool already on the host. */
const PROBES: ProbeSpec[] = [
  { id: "gcc", group: "build", command: "gcc", args: ["--version"] },
  { id: "clang", group: "build", command: "clang", args: ["--version"] },
  { id: "make", group: "build", command: "make", args: ["--version"] },
  { id: "cmake", group: "build", command: "cmake", args: ["--version"] },
  { id: "meson", group: "build", command: "meson", args: ["--version"] },
  { id: "ninja", group: "build", command: "ninja", args: ["--version"] },
  { id: "pkg-config", group: "build", command: "pkg-config", args: ["--version"] },
  { id: "libc", group: "build", command: "ldd", args: ["--version"] },
  { id: "ctest", group: "test", command: "ctest", args: ["--version"] },
  { id: "valgrind", group: "test", command: "valgrind", args: ["--version"] },
  { id: "dpkg-deb", group: "packaging", command: "dpkg-deb", args: ["--version"] },
  { id: "rpmbuild", group: "packaging", command: "rpmbuild", args: ["--version"] },
  { id: "appimagetool", group: "packaging", command: "appimagetool", args: ["--version"] },
  { id: "flatpak-builder", group: "packaging", command: "flatpak-builder", args: ["--version"] },
  { id: "snapcraft", group: "packaging", command: "snapcraft", args: ["--version"] },
  { id: "makepkg", group: "packaging", command: "makepkg", args: ["--version"] },
  { id: "podman", group: "containers", command: "podman", args: ["--version"] },
  {
    id: "mingw-gcc",
    group: "cross-compile",
    command: "x86_64-w64-mingw32-gcc",
    args: ["--version"],
  },
  {
    id: "aarch64-gcc",
    group: "cross-compile",
    command: "aarch64-linux-gnu-gcc",
    args: ["--version"],
  },
  { id: "qemu-aarch64", group: "cross-compile", command: "qemu-aarch64", args: ["--version"] },
  {
    id: "gtk4",
    group: "gui",
    command: "pkg-config",
    args: ["--modversion", "gtk4"],
    missingOnError: true,
  },
  {
    id: "qt6",
    group: "gui",
    command: "pkg-config",
    args: ["--modversion", "Qt6Core"],
    missingOnError: true,
  },
  { id: "wayland-scanner", group: "session", command: "wayland-scanner", args: ["--version"] },
  {
    id: "wayland-client",
    group: "session",
    command: "pkg-config",
    args: ["--modversion", "wayland-client"],
    missingOnError: true,
  },
  {
    id: "x11",
    group: "session",
    command: "pkg-config",
    args: ["--modversion", "x11"],
    missingOnError: true,
  },
  {
    id: "ncursesw",
    group: "tui",
    command: "pkg-config",
    args: ["--modversion", "ncursesw"],
    missingOnError: true,
  },
  { id: "bpftool", group: "runtime", command: "bpftool", args: ["version"] },
  {
    id: "liburing",
    group: "runtime",
    command: "pkg-config",
    args: ["--modversion", "liburing"],
    missingOnError: true,
  },
];

/** The project fields detection needs (a `Project` satisfies it). */
export interface LinuxProjectRef {
  id: string;
  name: string;
  path: string;
}

export interface LinuxToolchainDeps {
  exec: Exec;
  now?: () => number;
  /** Reads a host file (`/etc/os-release`, `/sys/...`); the real filesystem by default. */
  readHostFile?: (path: string) => string | null;
  /** The environment the session type comes from; `process.env` by default. */
  env?: NodeJS.ProcessEnv;
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

/**
 * Bounded probes for the Linux toolchain: the host distro and package manager, the build,
 * test, packaging, container, cross-compile, GUI, runtime, session, TUI and sandboxing tools,
 * plus the project's own markers. Nothing here installs, downloads, creates an account or
 * starts a service; a missing tool is a probe state and a reason, never an error. Reports are
 * cached per project folder until a refresh is asked for.
 */
export class LinuxToolchain {
  private readonly cache = new Map<string, LinuxToolchainReport>();
  private readonly now: () => number;
  private readonly readHostFile: (path: string) => string | null;
  private readonly env: NodeJS.ProcessEnv;

  constructor(private readonly deps: LinuxToolchainDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.readHostFile =
      deps.readHostFile ??
      ((path) => {
        try {
          return readFileSync(path, "utf8");
        } catch {
          return null;
        }
      });
    this.env = deps.env ?? process.env;
  }

  async detect(
    project: LinuxProjectRef,
    opts: { refresh?: boolean } = {},
  ): Promise<LinuxToolchainReport> {
    const cached = this.cache.get(project.path);
    if (cached && !opts.refresh) return { ...cached, cached: true };
    const report = await this.probe(project);
    this.cache.set(project.path, report);
    return report;
  }

  /** Drop every cached report (the host tools changed, or for tests). */
  clear(): void {
    this.cache.clear();
  }

  private async probe(project: LinuxProjectRef): Promise<LinuxToolchainReport> {
    const dir = project.path;
    const projectMarkers = this.probeProjectMarkers(dir);
    const base = {
      projectId: project.id,
      projectName: project.name,
      dir,
      projectMarkers,
      checkedAt: this.now(),
      cached: false,
    };
    const osReleaseText = this.readHostFile("/etc/os-release");
    if (osReleaseText === null) {
      return {
        ...base,
        host: "other",
        kernel: null,
        distro: { family: "unknown", id: null, name: null, version: null },
        packageManager: { name: "unknown", command: null, version: null },
        probes: [],
        linuxPipeline: "unavailable",
        reasons: [
          {
            code: "host-not-linux",
            detail:
              "no /etc/os-release: Linux toolchain detection runs on a Linux host (on Windows or macOS, use WSL2 or a container)",
          },
        ],
      };
    }

    const release = parseOsRelease(osReleaseText);
    const family = linuxFamily(release.id, release.like);
    const distro: LinuxDistroProbe = {
      family,
      id: release.id,
      name: release.name,
      version: release.version,
    };
    const reasons: LinuxToolchainReason[] = [];
    if (family === "unknown") {
      reasons.push({
        code: "distro-unknown",
        detail: `ID=${release.id ?? "?"} is not a matrix distro (Debian/Ubuntu, Fedora, Arch, openSUSE, Alpine, NixOS)`,
      });
    }

    const kernel = await this.probeKernel();
    const packageManager = await this.probePackageManager(family);
    if (family !== "unknown" && packageManager.command === null) {
      reasons.push({
        code: "package-manager-missing",
        detail: `${PACKAGE_MANAGERS[family]?.command ?? "the package manager"} is not installed for ${family}`,
      });
    }

    const probes: LinuxProbe[] = [];
    for (const spec of PROBES) probes.push(await this.probeTool(spec));
    probes.push(await this.probeDocker());
    probes.push(this.probeSession());
    probes.push(...this.probeKernelFeatures(kernel));

    const tool = (id: string) => probes.find((probe) => probe.id === id);
    const gcc = tool("gcc");
    const clang = tool("clang");
    const make = tool("make");
    if (gcc?.state !== "ok" && clang?.state !== "ok") {
      reasons.push({ code: "build-tool-missing", detail: "no C compiler found (gcc or clang)" });
    }
    if (make?.state !== "ok") {
      reasons.push({ code: "build-tool-missing", detail: "make is not installed" });
    }
    if (kernel !== null && kernelAtLeast(kernel, LINUX_IO_URING_MIN_KERNEL) === false) {
      reasons.push({
        code: "kernel-too-old",
        detail: `kernel ${kernel} is older than ${LINUX_IO_URING_MIN_KERNEL.join(".")}, the first io_uring kernel`,
      });
    }
    for (const marker of projectMarkers) {
      const packagingTool = packagingToolFor(marker);
      if (packagingTool && tool(packagingTool)?.state !== "ok") {
        reasons.push({
          code: "packaging-tool-missing",
          detail: `${marker} needs ${packagingTool}, which is not installed`,
        });
      }
    }
    if (tool("docker")?.state === "not-running") {
      reasons.push({
        code: "container-runtime-not-running",
        detail: "docker is installed but its daemon is not running",
      });
    }
    if (tool("gtk4")?.state !== "ok" && tool("qt6")?.state !== "ok") {
      reasons.push({
        code: "gui-toolkit-missing",
        detail: "neither GTK4 nor Qt6 development packages were found (pkg-config)",
      });
    }
    if (tool("session")?.state === "not-running") {
      reasons.push({
        code: "session-not-running",
        detail: "headless: no Wayland or X11 session in this environment",
      });
    }
    if (tool("landlock")?.state !== "ok") {
      reasons.push({
        code: "sandbox-unavailable",
        detail: `Landlock is not available (it needs kernel ${LINUX_LANDLOCK_MIN_KERNEL.join(".")}+ with CONFIG_SECURITY_LANDLOCK)`,
      });
    }

    const linuxPipeline: LinuxPipelineState =
      packageManager.command !== null &&
      (gcc?.state === "ok" || clang?.state === "ok") &&
      make?.state === "ok"
        ? "ready"
        : "partial";

    return {
      ...base,
      host: "linux",
      kernel,
      distro,
      packageManager,
      probes,
      linuxPipeline,
      reasons,
    };
  }

  private async probeKernel(): Promise<string | null> {
    const result = await this.deps.exec("uname", ["-r"], { timeoutMs: TOOL_TIMEOUT_MS });
    if (result.notFound || result.code !== 0) return null;
    return result.stdout.trim() || null;
  }

  private async probePackageManager(family: LinuxFamily): Promise<LinuxPackageManagerProbe> {
    const manager = PACKAGE_MANAGERS[family];
    if (!manager) return { name: "unknown", command: null, version: null };
    const result = await this.deps.exec(manager.command, ["--version"], {
      timeoutMs: TOOL_TIMEOUT_MS,
    });
    const version = firstVersion(`${result.stdout}\n${result.stderr}`);
    if (result.notFound) return { name: manager.name, command: null, version: null };
    return { name: manager.name, command: manager.command, version };
  }

  private async probeTool(spec: ProbeSpec): Promise<LinuxProbe> {
    const result = await this.deps.exec(spec.command, spec.args, { timeoutMs: TOOL_TIMEOUT_MS });
    const output = `${result.stdout}\n${result.stderr}`;
    const version = firstVersion(output);
    const base = { id: spec.id, group: spec.group };
    if (result.notFound) {
      return {
        ...base,
        state: "missing",
        version: null,
        detail: `${spec.command} is not installed`,
      };
    }
    if (result.timedOut) {
      return {
        ...base,
        state: "not-running",
        version: null,
        detail: `${spec.command} did not answer within ${TOOL_TIMEOUT_MS / 1000}s`,
      };
    }
    if (version) return { ...base, state: "ok", version, detail: `${spec.id} ${version}` };
    if (result.code !== 0) {
      const state: LinuxProbeState = spec.missingOnError ? "missing" : "not-running";
      return {
        ...base,
        state,
        version: null,
        detail: firstLine(result.stderr) || `${spec.command} exited with code ${result.code}`,
      };
    }
    return { ...base, state: "ok", version: null, detail: `${spec.command} answered` };
  }

  private async probeDocker(): Promise<LinuxProbe> {
    const probe = await this.probeTool({
      id: "docker",
      group: "containers",
      command: "docker",
      args: ["--version"],
    });
    if (probe.state !== "ok") return probe;
    const info = await this.deps.exec("docker", ["info", "--format", "{{.ServerVersion}}"], {
      timeoutMs: DAEMON_TIMEOUT_MS,
    });
    if (info.notFound || info.code !== 0) {
      return {
        ...probe,
        state: "not-running",
        detail: `docker ${probe.version ?? ""} is installed but its daemon is not running`.trim(),
      };
    }
    return probe;
  }

  private probeSession(): LinuxProbe {
    const type = (this.env.XDG_SESSION_TYPE ?? "").toLowerCase();
    const display = this.env.WAYLAND_DISPLAY ?? this.env.DISPLAY ?? null;
    const state: LinuxProbeState = type === "wayland" || type === "x11" ? "ok" : "not-running";
    return {
      id: "session",
      group: "session",
      state,
      version: type || null,
      detail:
        state === "ok"
          ? `${type} session${display ? ` on ${display}` : ""}`
          : `no Wayland or X11 session (XDG_SESSION_TYPE=${type || "unset"})`,
    };
  }

  private probeKernelFeatures(kernel: string | null): LinuxProbe[] {
    const probes: LinuxProbe[] = [];
    const atLeast = (min: KernelVersion) => (kernel === null ? null : kernelAtLeast(kernel, min));

    const ioUring = atLeast(LINUX_IO_URING_MIN_KERNEL);
    probes.push({
      id: "io_uring",
      group: "runtime",
      state: ioUring === null ? "missing" : ioUring ? "ok" : "wrong-version",
      version: kernel,
      detail:
        ioUring === null
          ? "kernel version unknown"
          : ioUring
            ? `kernel ${kernel} has io_uring (5.1+)`
            : `kernel ${kernel} is older than 5.1, the first io_uring kernel`,
    });

    const btf = this.readHostFile("/sys/kernel/btf/vmlinux");
    probes.push({
      id: "btf",
      group: "runtime",
      state: btf === null ? "missing" : "ok",
      version: null,
      detail:
        btf === null
          ? "/sys/kernel/btf/vmlinux is not readable: no BTF (CONFIG_DEBUG_INFO_BTF), so CO-RE eBPF cannot run"
          : "kernel BTF is available for CO-RE eBPF",
    });

    const lsm = this.readHostFile("/sys/kernel/security/lsm");
    const names = (lsm ?? "").split(",").map((name) => name.trim());
    const landlockSupported = atLeast(LINUX_LANDLOCK_MIN_KERNEL);
    let landlockState: LinuxProbeState = "missing";
    let landlockDetail =
      "/sys/kernel/security/lsm is not readable: Landlock needs CONFIG_SECURITY_LANDLOCK";
    if (landlockSupported === false) {
      landlockState = "wrong-version";
      landlockDetail = `kernel ${kernel} is older than 5.13, the first Landlock kernel`;
    } else if (names.includes("landlock")) {
      landlockState = "ok";
      landlockDetail = "Landlock is in the running kernel's LSM list";
    } else if (lsm !== null) {
      landlockDetail = `Landlock is not in the kernel's LSM list (${lsm.trim()})`;
    }
    probes.push({
      id: "landlock",
      group: "sandboxing",
      state: landlockState,
      version: kernel,
      detail: landlockDetail,
    });

    return probes;
  }

  private probeProjectMarkers(dir: string): string[] {
    if (!isDir(dir)) return [];
    const found: string[] = [];
    for (const marker of PROJECT_MARKERS) {
      if (existsSync(join(dir, marker.path))) found.push(marker.path);
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (entry.endsWith(".spec")) found.push(entry);
      if (/\.flatpak\.(json|ya?ml)$/.test(entry) || entry === "flatpak") found.push(entry);
    }
    return found;
  }
}

function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** The packaging tool a project marker needs, or null when it is not a packaging manifest. */
export function packagingToolFor(marker: string): string | null {
  const fixed = PROJECT_MARKERS.find((entry) => entry.path === marker)?.packaging?.tool;
  if (fixed) return fixed;
  if (marker.endsWith(".spec")) return "rpmbuild";
  if (marker === "flatpak" || /\.flatpak\.(json|ya?ml)$/.test(marker)) return "flatpak-builder";
  return null;
}
