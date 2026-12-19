import { existsSync, readFileSync } from "node:fs";
import {
  kernelAtLeast,
  LINUX_IO_URING_MIN_KERNEL,
  LINUX_LANDLOCK_MIN_KERNEL,
  type LinuxDistroProbe,
  type LinuxFamily,
  type LinuxPackageManagerProbe,
  type LinuxPipelineState,
  type LinuxProbe,
  type LinuxProbeState,
  type LinuxToolchainReason,
  type LinuxToolchainReport,
  linuxFamily,
  parseCapabilityMask,
  parseOsRelease,
} from "@codeden/contracts";
import type { Exec } from "../exec";
import { PACKAGE_MANAGERS, PROBES, probeDocker, runProbe, TOOL_TIMEOUT_MS } from "./linux-probes";
import { packagingToolFor, scanMarkers, scanSignals } from "./linux-project";

/** CAP_BPF and CAP_PERFMON (since 5.8) or CAP_SYS_ADMIN (root) let eBPF run. */
const CAP_BPF = 39;
const CAP_PERFMON = 38;
const CAP_SYS_ADMIN = 21;

/** Toolkits whose host libraries a GUI project needs (Rust-only toolkits build from cargo). */
const GUI_SIGNALS = new Set([
  "gtk4",
  "libadwaita",
  "qt6",
  "kirigami",
  "wxwidgets",
  "fltk",
  "sdl3",
  "pygobject",
]);

/** The project fields detection needs (a `Project` satisfies it). */
export interface LinuxProjectRef {
  id: string;
  name: string;
  path: string;
}

export interface LinuxToolchainDeps {
  exec: Exec;
  now?: () => number;
  /** Reads a host file (`/etc/os-release`, `/sys/...`, `/proc/...`); the real filesystem by default. */
  readHostFile?: (path: string) => string | null;
  /** Checks a host path (`/dev/kvm`); the real filesystem by default. */
  pathExists?: (path: string) => boolean;
  /** The environment the session type comes from; `process.env` by default. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Bounded probes for the Linux toolchain: the host distro and package manager, the build,
 * test, packaging, container, cross-compile, GUI, observability, runtime, session, TUI,
 * system-integration, i18n, accessibility, release and virtualization tools, plus the
 * project's own markers and toolkit signals. Nothing here installs, downloads, creates an
 * account, starts a service or raises privileges; a missing tool is a probe state and a
 * reason, never an error. Reports are cached per project folder until a refresh is asked for.
 */
export class LinuxToolchain {
  private readonly cache = new Map<string, LinuxToolchainReport>();
  private readonly now: () => number;
  private readonly readHostFile: (path: string) => string | null;
  private readonly pathExists: (path: string) => boolean;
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
    this.pathExists = deps.pathExists ?? ((path) => existsSync(path));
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
    const projectMarkers = scanMarkers(dir);
    const signals = scanSignals(dir);
    const base = {
      projectId: project.id,
      projectName: project.name,
      dir,
      projectMarkers,
      signals,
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
    for (const spec of PROBES) probes.push(await runProbe(this.deps.exec, spec));
    probes.push(await probeDocker(this.deps.exec));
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
    if (tool("io-uring-sysctl")?.state === "not-running") {
      reasons.push({
        code: "io-uring-disabled",
        detail: "io_uring is disabled by kernel.io_uring_disabled (see the probe for the value)",
      });
    }
    if (tool("btf")?.state !== "ok" || tool("cap-bpf")?.state !== "ok") {
      reasons.push({
        code: "ebpf-unavailable",
        detail:
          "eBPF cannot run here: it needs kernel BTF and CAP_BPF/CAP_PERFMON (or root); CodeDen never raises privileges",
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
    const guiProject = signals.some((signal) => GUI_SIGNALS.has(signal.id));
    if (guiProject && tool("gtk4")?.state !== "ok" && tool("qt6")?.state !== "ok") {
      reasons.push({
        code: "gui-toolkit-missing",
        detail: "this GUI project needs GTK4 or Qt6 development packages, and neither was found",
      });
    }
    if (guiProject && tool("session")?.state === "not-running") {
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
    const probe = await runProbe(this.deps.exec, {
      id: manager.name,
      group: "build",
      command: manager.command,
      args: ["--version"],
    });
    if (probe.state === "missing") return { name: manager.name, command: null, version: null };
    return { name: manager.name, command: manager.command, version: probe.version };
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
    const atLeast = (min: [number, number, number?]) =>
      kernel === null ? null : kernelAtLeast(kernel, min);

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

    const ioUringDisabled = this.readHostFile("/proc/sys/kernel/io_uring_disabled");
    probes.push({
      id: "io-uring-sysctl",
      group: "runtime",
      state:
        ioUringDisabled === null
          ? "missing"
          : ioUringDisabled.trim() === "0"
            ? "ok"
            : "not-running",
      version: ioUringDisabled?.trim() ?? null,
      detail:
        ioUringDisabled === null
          ? "/proc/sys/kernel/io_uring_disabled is not readable (kernel before 6.6 has no such knob)"
          : ioUringDisabled.trim() === "0"
            ? "io_uring is enabled for this process"
            : `io_uring is disabled by kernel.io_uring_disabled=${ioUringDisabled.trim()} (1: unprivileged only, 2: everyone)`,
    });

    const btf = this.readHostFile("/sys/kernel/btf/vmlinux");
    probes.push({
      id: "btf",
      group: "observability",
      state: btf === null ? "missing" : "ok",
      version: null,
      detail:
        btf === null
          ? "/sys/kernel/btf/vmlinux is not readable: no BTF (CONFIG_DEBUG_INFO_BTF), so CO-RE eBPF cannot run"
          : "kernel BTF is available for CO-RE eBPF",
    });

    const capabilities = this.readHostFile("/proc/self/status")
      ?.split(/\r?\n/)
      .find((line) => line.startsWith("CapEff:"));
    const caps = capabilities ? parseCapabilityMask(capabilities.split(/\s+/)[1] ?? "") : null;
    const canBpf = caps?.some(
      (cap) => cap === CAP_BPF || cap === CAP_PERFMON || cap === CAP_SYS_ADMIN,
    );
    probes.push({
      id: "cap-bpf",
      group: "observability",
      state: caps === null ? "missing" : canBpf ? "ok" : "missing",
      version: null,
      detail:
        caps === null
          ? "CapEff is not readable from /proc/self/status"
          : canBpf
            ? "CAP_BPF, CAP_PERFMON or CAP_SYS_ADMIN is effective"
            : "no CAP_BPF/CAP_PERFMON/CAP_SYS_ADMIN in the effective set: most eBPF needs privileges CodeDen does not raise",
    });

    const seccomp = this.readHostFile("/proc/sys/kernel/seccomp/actions_avail");
    probes.push({
      id: "seccomp",
      group: "sandboxing",
      state: seccomp === null ? "missing" : "ok",
      version: null,
      detail:
        seccomp === null
          ? "/proc/sys/kernel/seccomp/actions_avail is not readable: seccomp-bpf is not exposed"
          : `seccomp actions: ${seccomp.trim()}${seccomp.includes("user_notif") ? " (user notification available)" : ""}`,
    });

    const lsm = this.readHostFile("/sys/kernel/security/lsm");
    const names = (lsm ?? "").split(",").map((name) => name.trim());
    probes.push({
      id: "bpf-lsm",
      group: "sandboxing",
      state: names.includes("bpf") ? "ok" : "missing",
      version: null,
      detail:
        lsm === null
          ? "/sys/kernel/security/lsm is not readable"
          : names.includes("bpf")
            ? "BPF LSM is active"
            : "BPF LSM is not in the kernel's LSM list (CONFIG_BPF_LSM, lsm=...bpf)",
    });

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

    probes.push({
      id: "kvm",
      group: "virtualization",
      state: this.pathExists("/dev/kvm") ? "ok" : "missing",
      version: null,
      detail: this.pathExists("/dev/kvm")
        ? "/dev/kvm exists: hardware virtualization is exposed"
        : "/dev/kvm is absent: no hardware virtualization (nested VMs, slow emulation only)",
    });

    return probes;
  }
}
