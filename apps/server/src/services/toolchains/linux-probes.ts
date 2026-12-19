import {
  firstVersion,
  type LinuxFamily,
  type LinuxProbe,
  type LinuxProbeGroup,
  type LinuxProbeState,
} from "@codeden/contracts";
import type { Exec } from "../exec";

/** A bounded version probe: a hanging tool never stalls the settings page. */
export const TOOL_TIMEOUT_MS = 5_000;
/** A bounded daemon check (`docker info`). */
export const DAEMON_TIMEOUT_MS = 5_000;

/** The package manager each matrix family uses. */
export const PACKAGE_MANAGERS: Partial<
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

export interface ProbeSpec {
  id: string;
  group: LinuxProbeGroup;
  command: string;
  args: string[];
  /** A non-zero exit means "not installed" (pkg-config for a missing module), not "not running". */
  missingOnError?: boolean;
}

const pkg = (id: string, module: string, group: LinuxProbeGroup): ProbeSpec => ({
  id,
  group,
  command: "pkg-config",
  args: ["--modversion", module],
  missingOnError: true,
});

/**
 * The version probes, one bounded exec each of a tool already on the host. They cover the
 * brief's matrix stages (build, test, packaging, containers, cross-compile) and part 2 (GUI,
 * observability, runtime, session, TUI, system integration, i18n, accessibility, release,
 * virtualization).
 */
export const PROBES: ProbeSpec[] = [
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
  { id: "buildah", group: "virtualization", command: "buildah", args: ["--version"] },
  { id: "skopeo", group: "virtualization", command: "skopeo", args: ["--version"] },
  { id: "qemu", group: "virtualization", command: "qemu-system-x86_64", args: ["--version"] },
  { id: "libvirt", group: "virtualization", command: "virsh", args: ["--version"] },
  { id: "lxc", group: "virtualization", command: "lxc", args: ["--version"] },
  { id: "bubblewrap", group: "virtualization", command: "bwrap", args: ["--version"] },
  { id: "proot-distro", group: "virtualization", command: "proot-distro", args: ["--version"] },
  { id: "gvisor", group: "virtualization", command: "runsc", args: ["--version"] },
  { id: "firecracker", group: "virtualization", command: "firecracker", args: ["--version"] },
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
  pkg("gtk4", "gtk4", "gui"),
  pkg("qt6", "Qt6Core", "gui"),
  { id: "wxwidgets", group: "gui", command: "wx-config", args: ["--version"] },
  pkg("fltk", "fltk", "gui"),
  pkg("sdl3", "sdl3", "gui"),
  { id: "bpftrace", group: "observability", command: "bpftrace", args: ["--version"] },
  pkg("libbpf", "libbpf", "observability"),
  { id: "bpftool", group: "observability", command: "bpftool", args: ["version"] },
  pkg("liburing", "liburing", "runtime"),
  { id: "wayland-scanner", group: "session", command: "wayland-scanner", args: ["--version"] },
  pkg("wayland-client", "wayland-client", "session"),
  pkg("x11", "x11", "session"),
  pkg("ncursesw", "ncursesw", "tui"),
  { id: "cups", group: "system", command: "cups-config", args: ["--version"] },
  { id: "networkmanager", group: "system", command: "nmcli", args: ["--version"] },
  { id: "upower", group: "system", command: "upower", args: ["--version"] },
  pkg("libinput", "libinput", "system"),
  { id: "v4l2", group: "system", command: "v4l2-ctl", args: ["--version"] },
  pkg("alsa", "alsa", "system"),
  { id: "pipewire", group: "system", command: "wpctl", args: ["--version"] },
  { id: "systemd", group: "system", command: "systemctl", args: ["--version"] },
  { id: "udev", group: "system", command: "udevadm", args: ["--version"] },
  { id: "polkit", group: "system", command: "pkaction", args: ["--version"] },
  { id: "dbus", group: "system", command: "dbus-daemon", args: ["--version"] },
  { id: "msgfmt", group: "i18n", command: "msgfmt", args: ["--version"] },
  { id: "intltoolize", group: "i18n", command: "intltoolize", args: ["--version"] },
  { id: "pybabel", group: "i18n", command: "pybabel", args: ["--version"] },
  pkg("atspi", "atspi-2", "accessibility"),
  { id: "orca", group: "accessibility", command: "orca", args: ["--version"] },
  { id: "accerciser", group: "accessibility", command: "accerciser", args: ["--version"] },
  { id: "lintian", group: "release", command: "lintian", args: ["--version"] },
  { id: "rpmlint", group: "release", command: "rpmlint", args: ["--version"] },
  { id: "dpkg-shlibdeps", group: "release", command: "dpkg-shlibdeps", args: ["--version"] },
  { id: "gpg", group: "release", command: "gpg", args: ["--version"] },
];

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

/** Run one bounded probe and map its result to a named state. */
export async function runProbe(exec: Exec, spec: ProbeSpec): Promise<LinuxProbe> {
  const result = await exec(spec.command, spec.args, { timeoutMs: TOOL_TIMEOUT_MS });
  const output = `${result.stdout}\n${result.stderr}`;
  const version = firstVersion(output);
  const base = { id: spec.id, group: spec.group };
  if (result.notFound) {
    return { ...base, state: "missing", version: null, detail: `${spec.command} is not installed` };
  }
  if (result.timedOut) {
    return {
      ...base,
      state: "not-running",
      version: null,
      detail: `${spec.command} did not answer within ${TOOL_TIMEOUT_MS / 1000}s`,
    };
  }
  if (version) {
    // The libc row matters most for what it is: musl (Alpine) and glibc (the others) differ
    // in compatibility, and both print a bare version.
    if (spec.id === "libc") {
      const kind = /musl/i.test(output)
        ? "musl"
        : /glibc|GNU libc|GNU C Library/i.test(output)
          ? "glibc"
          : "libc";
      return { ...base, state: "ok", version, detail: `${kind} ${version}` };
    }
    return { ...base, state: "ok", version, detail: `${spec.id} ${version}` };
  }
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

/** A Docker probe that separates "installed" from "daemon running". */
export async function probeDocker(exec: Exec): Promise<LinuxProbe> {
  const probe = await runProbe(exec, {
    id: "docker",
    group: "containers",
    command: "docker",
    args: ["--version"],
  });
  if (probe.state !== "ok") return probe;
  const info = await exec("docker", ["info", "--format", "{{.ServerVersion}}"], {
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
