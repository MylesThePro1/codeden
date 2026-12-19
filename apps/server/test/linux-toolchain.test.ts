import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import { type LinuxProjectRef, LinuxToolchain } from "../src/services/toolchains/linux";
import { packagingToolFor } from "../src/services/toolchains/linux-project";

const FIXTURES = join(import.meta.dirname, "fixtures", "linux-toolchain");

const UBUNTU = `NAME="Ubuntu"
ID=ubuntu
ID_LIKE=debian
PRETTY_NAME="Ubuntu 26.04 LTS"
VERSION_ID="26.04"
`;
const FEDORA = `NAME="Fedora Linux"
ID=fedora
PRETTY_NAME="Fedora Linux 43 (Workstation Edition)"
VERSION_ID=43
`;
const ALPINE = `NAME="Alpine Linux"
ID=alpine
PRETTY_NAME="Alpine Linux v3.23"
VERSION_ID=3.23
`;

/** Fake CLIs: a map from "command args" to a result (commands match by file name). */
function fakeExec(table: Record<string, Partial<ExecResult>>, calls: string[] = []): Exec {
  return async (command, args) => {
    const key = [basename(command), ...args].join(" ");
    calls.push(key);
    const hit = table[key];
    if (!hit)
      return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
    return {
      code: 0,
      stdout: "",
      stderr: "",
      notFound: false,
      timedOut: false,
      path: `/bin/${command}`,
      ...hit,
    };
  };
}

function hostFiles(files: Record<string, string>): (path: string) => string | null {
  return (path) => files[path] ?? null;
}

function project(folder: string): LinuxProjectRef {
  return { id: "p1", name: folder, path: join(FIXTURES, folder) };
}

function tool(
  table: Record<string, Partial<ExecResult>>,
  files: Record<string, string>,
  opts: { calls?: string[]; env?: NodeJS.ProcessEnv } = {},
) {
  return new LinuxToolchain({
    exec: fakeExec(table, opts.calls),
    readHostFile: hostFiles(files),
    env: opts.env ?? {},
    now: () => 1_000,
  });
}

const UBUNTU_BOX = {
  "uname -r": { stdout: "6.12.0-15-generic\n" },
  "apt-get --version": { stdout: "apt 3.0.3 (amd64)" },
  "gcc --version": { stdout: "gcc (Ubuntu 15.2.0-4) 15.2.0" },
  "make --version": { stdout: "GNU Make 4.4.1" },
  "pkg-config --version": { stdout: "2.3.0" },
  "pkg-config --modversion gtk4": { stdout: "4.20.1" },
  "docker --version": { stdout: "Docker version 28.5.1, build x" },
  "docker info --format {{.ServerVersion}}": { stdout: "28.5.1" },
  "ldd --version": { stdout: "ldd (Ubuntu GLIBC 2.42-0ubuntu3) 2.42" },
  "dpkg-deb --version": { stdout: "Debian dpkg-deb 1.22.6" },
};

const UBUNTU_FILES = {
  "/etc/os-release": UBUNTU,
  "/sys/kernel/security/lsm": "lockdown,capability,landlock,yama",
  "/sys/kernel/btf/vmlinux": "",
  "/proc/self/status": "Name:\tnode\nCapEff:\t000000c000000000\n",
};

describe("Linux toolchain detection", () => {
  it("reads a full Ubuntu dev box as ready, with no reasons", async () => {
    const report = await tool(UBUNTU_BOX, UBUNTU_FILES, {
      env: { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" },
    }).detect(project("ubuntu-dev"));

    expect(report.host).toBe("linux");
    expect(report.kernel).toBe("6.12.0-15-generic");
    expect(report.distro).toEqual({
      family: "debian",
      id: "ubuntu",
      name: "Ubuntu 26.04 LTS",
      version: "26.04",
    });
    expect(report.packageManager).toEqual({ name: "apt", command: "apt-get", version: "3.0.3" });
    expect(report.projectMarkers).toEqual([
      "CMakeLists.txt",
      "Makefile",
      "Cargo.toml",
      "Dockerfile",
      ".github/workflows",
      "debian/control",
    ]);
    expect(report.signals).toEqual([
      { id: "gtk4", file: "Cargo.toml", evidence: 'gtk4 = "0.9"' },
      { id: "ratatui", file: "Cargo.toml", evidence: 'ratatui = "0.29"' },
    ]);
    expect(report.linuxPipeline).toBe("ready");
    expect(report.reasons).toEqual([]);
    const probe = (id: string) => report.probes.find((p) => p.id === id);
    expect(probe("gcc")).toMatchObject({ state: "ok", version: "15.2.0" });
    expect(probe("libc")).toMatchObject({ state: "ok", version: "2.42", detail: "glibc 2.42" });
    expect(probe("docker")).toMatchObject({ state: "ok", version: "28.5.1" });
    expect(probe("gtk4")).toMatchObject({ state: "ok", version: "4.20.1" });
    expect(probe("session")).toMatchObject({ state: "ok", version: "wayland" });
    expect(probe("io_uring")).toMatchObject({ state: "ok" });
    expect(probe("landlock")).toMatchObject({ state: "ok" });
    expect(probe("btf")).toMatchObject({ state: "ok" });
    expect(report.cached).toBe(false);
    expect(report.checkedAt).toBe(1_000);
  });

  it("names a stopped Docker daemon, a missing packaging tool and a headless session", async () => {
    const report = await tool(
      {
        "uname -r": { stdout: "6.6.0-100.fc43.x86_64" },
        "dnf --version": { stdout: "4.21.0" },
        "gcc --version": { stdout: "gcc (GCC) 15.2.1 20251001" },
        "make --version": { stdout: "GNU Make 4.4.1" },
        "docker --version": { stdout: "Docker version 28.5.1, build x" },
        "docker info --format {{.ServerVersion}}": {
          code: 1,
          stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.",
        },
        "pkg-config --version": { stdout: "2.3.0" },
        "pkg-config --modversion gtk4": { code: 1, stderr: "Package gtk4 was not found" },
        "pkg-config --modversion Qt6Core": { code: 1, stderr: "Package Qt6Core was not found" },
      },
      { "/etc/os-release": FEDORA },
      { env: { XDG_SESSION_TYPE: "tty" } },
    ).detect(project("fedora-snap"));

    expect(report.distro.family).toBe("fedora");
    expect(report.linuxPipeline).toBe("ready");
    expect(report.reasons.map((r) => r.code)).toEqual([
      "ebpf-unavailable",
      "packaging-tool-missing",
      "container-runtime-not-running",
      "gui-toolkit-missing",
      "session-not-running",
      "sandbox-unavailable",
    ]);
    expect(report.reasons.find((r) => r.code === "packaging-tool-missing")?.detail).toContain(
      "snapcraft.yaml needs snapcraft",
    );
    expect(report.probes.find((p) => p.id === "docker")).toMatchObject({
      state: "not-running",
      version: "28.5.1",
    });
  });

  it("reports an old Alpine kernel and a bare toolchain as partial", async () => {
    const report = await tool(
      {
        "uname -r": { stdout: "4.19.0-lts" },
        "ldd --version": { stderr: "musl libc (x86_64)\nVersion 1.2.5" },
      },
      {
        "/etc/os-release": ALPINE,
      },
    ).detect(project("alpine-minimal"));

    expect(report.distro.family).toBe("alpine");
    expect(report.packageManager).toEqual({ name: "apk", command: null, version: null });
    expect(report.linuxPipeline).toBe("partial");
    expect(report.reasons.map((r) => r.code)).toEqual([
      "package-manager-missing",
      "build-tool-missing",
      "build-tool-missing",
      "kernel-too-old",
      "ebpf-unavailable",
      "sandbox-unavailable",
    ]);
    expect(report.probes.find((p) => p.id === "io_uring")).toMatchObject({
      state: "wrong-version",
    });
    expect(report.probes.find((p) => p.id === "landlock")).toMatchObject({
      state: "wrong-version",
    });
  });

  it("does not probe anything when the host is not Linux", async () => {
    const calls: string[] = [];
    const report = await tool({}, {}, { calls }).detect(project("ubuntu-dev"));
    expect(report.host).toBe("other");
    expect(report.probes).toEqual([]);
    expect(report.linuxPipeline).toBe("unavailable");
    expect(report.reasons.map((r) => r.code)).toEqual(["host-not-linux"]);
    expect(calls).toEqual([]);
  });

  it("reports a missing project folder without throwing", async () => {
    const report = await tool(UBUNTU_BOX, UBUNTU_FILES).detect(project("does-not-exist"));
    expect(report.projectMarkers).toEqual([]);
    expect(report.host).toBe("linux");
  });

  it("caches per project folder until a refresh is asked for", async () => {
    const calls: string[] = [];
    const detection = tool(UBUNTU_BOX, UBUNTU_FILES, { calls });
    const first = await detection.detect(project("ubuntu-dev"));
    const second = await detection.detect(project("ubuntu-dev"));
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(calls.filter((c) => c === "uname -r")).toHaveLength(1);
    const refreshed = await detection.detect(project("ubuntu-dev"), { refresh: true });
    expect(refreshed.cached).toBe(false);
    expect(calls.filter((c) => c === "uname -r")).toHaveLength(2);
  });

  it("maps packaging manifests to the tool they need", () => {
    expect(packagingToolFor("debian/control")).toBe("dpkg-deb");
    expect(packagingToolFor("PKGBUILD")).toBe("makepkg");
    expect(packagingToolFor("imperium.spec")).toBe("rpmbuild");
    expect(packagingToolFor("org.example.App.flatpak.json")).toBe("flatpak-builder");
    expect(packagingToolFor("flatpak")).toBe("flatpak-builder");
    expect(packagingToolFor("CMakeLists.txt")).toBeNull();
  });
});
