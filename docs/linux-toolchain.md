# Linux toolchain

How CodeDen works with a Linux development and packaging pipeline: the six distro families the
brief names (Debian/Ubuntu, Fedora, Arch, openSUSE, Alpine, NixOS), the stages from detection to
cross-compilation, the packaging formats (deb, rpm, AppImage, Flatpak, Snap, pacman), and the part
2 areas (GUI toolkits, eBPF, io_uring, sandboxing, TUI frameworks, system integration, i18n,
accessibility, release engineering, virtualization).

This document is the contract. It says what CodeDen supports itself, what it only guides you
through, what is planned, and what it cannot do yet and why. Versions move quickly: every number
below is pinned to **2026-12-18** and was checked against the primary source named in the
[verified versions](#verified-versions-2026-12-18) table. Anything that could not be checked is
in the [unverified register](#unverified-register) and is not presented as fact.

The machine-readable half lives in the product: Settings → Linux toolchain shows, per project,
the host distro and package manager, every probe's named state and the project's toolkit
signals. Detection is bounded and read-only; it never installs, downloads, creates an account,
starts a service or raises privileges.

## What CodeDen will and will not do

- **It reads.** `/etc/os-release`, `/etc/kernel`, `/proc` and `/sys` files, capped manifest files in
  the project, and each tool's own `--version`.
- **It never writes to the system.** No `apt install`, no `dnf install`, no `pacman -S`, no
  `zypper`, `apk` or `nix` commands. Installing a toolchain is your job, run by you (or by an agent
  command you approve), with the distro's own tool.
- **It never creates accounts or keys.** Signing keys, store accounts and Flatpak/Snap publisher
  credentials stay yours; CodeDen uses the secret store it already has for the tokens you give it.
- **It never raises privileges.** A probe that would need root reports an honest
  `missing`/`not-running` state instead. eBPF is the clearest case: most dev boxes cannot load BPF
  programs, and the report says so rather than pretending.
- **It starts nothing.** No container, VM, daemon or display server is started by detection. The
  `docker` probe runs `docker info` to tell "installed" from "daemon running", nothing more.
- **The commands in this document are yours to run.** They are written to be copy-pasted into a
  CodeDen terminal or a session, where the approval rails see them like any other command.

## The matrix

Status values:

- **supported** - CodeDen does it in this slice.
- **external** - the distro, tool or service does it; CodeDen documents the workflow and gets out of
  the way. Not a CodeDen feature.
- **planned** - designed, not in this slice.
- **unavailable** - blocked here; the blocker is named.

Six distro rows × six stages = **36 cells**. The stages are the brief's: detection, build, test,
packaging, containers, cross-compile.

| # | Distro | Detection | Build | Test | Packaging | Containers | Cross-compile |
|---|---|---|---|---|---|---|---|
| 1 | **Debian/Ubuntu** (`debian`, `ubuntu`) | **supported**: os-release → family `debian`, probes `apt-get` | **external**: gcc/clang, make, cmake, meson, ninja from apt | **external**: ctest, valgrind | **external**: `dpkg-deb` native; rpm, AppImage, Flatpak, Snap, pacman too (a tool is only the tool) | **external**: docker/podman; `debian`/`ubuntu` images | **external**: `gcc-mingw-w64`, `gcc-aarch64-linux-gnu`, `qemu-user-static` |
| 2 | **Fedora** (`fedora`, RHEL family) | **supported**: family `fedora`, probes `dnf` | **external**: `@development-tools`, gcc/clang, make, cmake, meson, ninja from dnf | **external**: ctest, valgrind | **external**: `rpmbuild` native; others by tool | **external**: docker/podman; `fedora` image | **external**: mingw and aarch64 cross packages from dnf |
| 3 | **Arch** (`arch`, Manjaro) | **supported**: family `arch`, probes `pacman` | **external**: `base-devel`, cmake, meson, ninja from pacman | **external**: ctest, valgrind | **external**: `makepkg` native (PKGBUILD); others by tool | **external**: docker/podman; `archlinux` image | **external**: `mingw-w64-gcc`, `aarch64-linux-gnu-gcc`, qemu-user |
| 4 | **openSUSE** (`opensuse-*`, SLE) | **supported**: family `opensuse`, probes `zypper` | **external**: `-t pattern devel_basis`, cmake, meson, ninja from zypper | **external**: ctest, valgrind | **external**: `rpmbuild` native (OBS also builds deb/AppImage); others by tool | **external**: docker/podman; `opensuse/tumbleweed` image | **external**: cross packages from zypper |
| 5 | **Alpine** (`alpine`) | **supported**: family `alpine`, probes `apk`; musl libc (the `libc` probe reports it) | **external**: `build-base`, cmake, meson, ninja from apk | **external**: ctest, valgrind | **external**: `abuild` is Alpine's native builder (not in the probe set); rpm/deb/AppImage/Flatpak/Snap tools where packaged | **external**: docker/podman; `alpine` image | **external**: cross packages from apk |
| 6 | **NixOS** (`nixos`) | **supported**: family `nixos`, probes `nix` | **external**: `nix-shell`/devshells with gcc, cmake, meson, ninja | **external**: ctest, valgrind from nixpkgs | **external**: nixpkgs builders; the same packaging tools inside a devshell | **external**: docker/podman; `nixos/nix` image | **external**: nixpkgs cross sets (`pkgsCross`) |

Notes that apply to every row:

- **The probe is the authority, not the table.** A tool that the distro packages differently is
  reported by its probe state. The matrix says what the pipeline needs, not what is installed.
- **Derivatives follow `ID_LIKE`.** Linux Mint and Pop!_OS are `debian`; RHEL, CentOS, Rocky and
  Alma are `fedora`; Manjaro is `arch`. Detection parses `ID` then `ID_LIKE`, so a derivative is
  never "unknown" just because its `ID` is new.
- **Package names move between releases.** The names above are the conventional ones; check your
  distro's package index before copying. They were not checked against each release in this
  session.
- **musl is not glibc.** Alpine links against musl, so prebuilt glibc binaries (some AppImage
  tooling, some vendor SDKs) may not run there. Build from source, or use the distro's package.
  NixOS has the same problem from the other side: it has no FHS `/lib`, so anything that hard-codes
  FHS paths needs `nix-ld`, a devshell or a container.
- **Detection runs on a Linux host.** On Windows or macOS the report says `host: other` and probes
  nothing; use WSL2 or a container (see [Hosts that are not Linux](#hosts-that-are-not-linux)).

## Packaging formats and their verify gates

Six formats, one row each. The commands are user-run; CodeDen detects the tool and documents the
gate.

| Format | Tool (probe id) | Build (user-run) | Verify gate |
|---|---|---|---|
| **deb** | `dpkg-deb` | `debuild -us -uc` or `dpkg-buildpackage -us -uc` (from `debian/`) | `lintian ../*.changes`; `dpkg-shlibdeps` for library deps; `dpkg -i` then `dpkg -s <pkg>` |
| **rpm** | `rpmbuild` | `rpmbuild -ba <pkg>.spec` | `rpmlint <pkg>.rpm`; `rpm -Kv` signature check; `rpm -qpR` deps |
| **AppImage** | `appimagetool` | `appimagetool AppDir/` (or an `AppImageBuilder.yml`) | run it on a clean box; `--appimage-extract` to inspect; digest in the release notes |
| **Flatpak** | `flatpak-builder` | `flatpak-builder --repo=repo build-dir <manifest>.json` | `flatpak build-finish` review; `flatpak install --user repo <app-id>` then run; `flatpak run` with `--debug` |
| **Snap** | `snapcraft` | `snapcraft pack` | `snapcraft lint *.snap`; `snap install --dangerous *.snap` then `snap run <name>` |
| **pacman** | `makepkg` | `makepkg -s` (PKGBUILD) | `namcap *.pkg.tar.zst`; `pacman -Qip`/`-Qlp`; install with `pacman -U` |

### Packaging guidance

- **Start from the project's own markers.** Detection marks `debian/control`, `PKGBUILD`,
  `*.spec`, `snapcraft.yaml`, AppImage builder files, Flatpak manifests and `flatpak/`. A marker
  with its tool missing is a named reason (`debian/control needs dpkg-deb, which is not
  installed`), not a silent skip.
- **deb**: keep `debian/` in the repo, build in a clean chroot (`pbuilder`/`sbuild`) so the build
  deps are the declared ones. `dpkg-shlibdeps` is the gate for the runtime library list; hand-written
  `Depends` drifts from what the binary actually links.
- **rpm**: `rpmbuild` in a mock chroot for the same reason. `rpmlint` catches the usual spec bugs
  (missing `%license`, unowned directories, executable docs).
- **AppImage**: bundle the GTK/Qt runtime deliberately; an AppImage that depends on the host's
  GTK is not portable. Test on the oldest target distro you claim.
- **Flatpak**: prefer the freedesktop or GNOME/KDE runtimes over bundling; list `finish-args`
  narrowly (Wayland + `--socket=wayland`, `--socket=fallback-x11`, portals). The repo is the
  artifact; the store submission stays yours.
- **Snap**: `snapcraft.yaml` base and confinement (`strict` with plugs) decide more than the app.
  Classic confinement needs the store's review. `snapcraft lint` before upload.
- **pacman**: a PKGBUILD is a build script, not a sandbox: `makepkg` runs in your user session.
  `namcap` before publishing to the AUR.
- **One format is not the other.** Detection having a tool is not a working package: the verify gate
  in the table is the evidence.

## Containers and the CI tiers

- **Local containers** are detected, never created: `docker` (with the daemon state), `podman`,
  `buildah`, `skopeo`.
- **The matrix in CI** is a container run per distro: `debian:13`, `ubuntu:26.04`, `fedora:45`,
  `archlinux:latest`, `opensuse/tumbleweed`, `alpine:3.25`, `nixos/nix`. Tag names are the distro's
  current ones at the pin date; `latest` is deliberately not used except where Arch has only rolling.
- **CI tier 1**: the default branch on `ubuntu-latest` - build, `pnpm test`-style unit tests,
  packaging lint.
- **CI tier 2**: the distro matrix (nightly or on demand), one container per row, each running the
  build and the test suite.
- **CI tier 3**: release gates - the verify gates above plus signature checks, run before a
  release is published. These are templates in your repository; CodeDen does not hold keys.
- **`/dev/kvm`** is probed: without it, QEMU falls back to slow emulation and nested virtualization
  is unavailable.

## Cross-compile

Every row can build for a foreign target; detection names the tools it finds and nothing more.

| Target | Tool (probe id) | Typical packages |
|---|---|---|
| Windows (x86_64) | `mingw-gcc` | `gcc-mingw-w64` (Debian), `mingw64-gcc` (Fedora), `mingw-w64-gcc` (Arch) |
| Linux (aarch64) | `aarch64-gcc` | `gcc-aarch64-linux-gnu` (Debian/Ubuntu), `gcc-c++-aarch64-linux-gnu` (Fedora) |
| Run aarch64 binaries | `qemu-aarch64` | `qemu-user-static` (Debian), `qemu-user` (others) |

Rust and Go cross-compile without a C cross compiler for pure code (`cargo build --target`,
`GOOS=linux GOARCH=arm64`); a project using `cc` crates or cgo needs the cross compiler too.
The `mingw-gcc` probe is only a signal: `x86_64-w64-mingw32-gcc --version` answering does not mean
your headers or libraries are available for that target.

## Part 2: GUI toolkits

Wayland-first is the default guidance:

- **Wayland** is the session. Use **XDG portals** (`org.freedesktop.portal.*`) for file dialogs,
  screenshots, notifications, settings and opening URIs, so the app works on every compositor.
- **Xwayland** keeps legacy X11 apps and X11-only toolkits working inside a Wayland session.
- **X11 on a headless box** (Xvfb) is only for a holdout DE or an X11-only test, never the default.

### The X11 session cutover, verified from primary sources

This is about the *desktop session* (logging in on Xorg), not about X11 applications, which
keep running through Xwayland.

| Project | What changed | Verified from |
|---|---|---|
| **GNOME** | X11 session disabled by default in GNOME 49; removed in GNOME 50 (released **2026-03-18**) | GNOME 49 release notes ("Disabled X11 Session"), the GNOME X11 removal announcement and FAQ, release.gnome.org/50 |
| **KDE Plasma** | Plasma **6.8** (released **2026-10-14**) removed the Plasma X11 session; 6.7 was the last with it | kde.org Plasma 6.8 announcement; the Plasma team's "Going all-in on a Wayland future" |
| **Ubuntu** | Ubuntu 25.10 dropped the GNOME on Xorg session; Ubuntu 26.04 LTS runs the Ubuntu Desktop session on Wayland only | Ubuntu 26.04 release notes ("Wayland session", changed in 25.10) |
| **Fedora** | Fedora 43 removed the GNOME X11 packages; the Plasma 6.8 update removed `kwin-x11` from Fedora 44/45 | Fedora change page `Changes/WaylandOnlyGNOME`; FESCo decision reported by LWN |
| **RHEL** | RHEL 10 removed the X.Org server (`xorg-x11-server`); Wayland only, X11 apps through Xwayland | RHEL 10 release notes (removed features, graphics); Red Hat's RHEL 10 Wayland plan |

Guidance that follows: target Wayland, ship Xwayland compatibility, and do not test a GUI on a
bare X11 session unless you specifically support a holdout desktop (Xfce, MATE, i3, ... still
run X11 sessions). On a headless CI box, `xvfb-run` is the pragmatic way to run a GUI test.

### Toolkits and how detection sees them

Detection reads the project's own artifacts - manifests and UI files - and reports each hit as a
signal with the file and evidence line. Host libraries are separate probes.

| Toolkit | Project signal (what detection reads) | Host probe |
|---|---|---|
| **GTK4 / libadwaita** (GNOME) | `gtk4`/`libadwaita`/`adw` in Cargo.toml, meson `dependency('gtk4')`, `.blp` Blueprint files; `PyGObject` imports are reported as the `pygobject` signal | `gtk4` (pkg-config) |
| **Qt6 / Kirigami** (KDE) | `Qt6`, `PySide6`, `PyQt6`, `Kirigami` in manifests, `.ui` and `.qml` files | `qt6` (pkg-config `Qt6Core`) |
| **Slint** | `slint` in Cargo.toml or CMake | none (Rust crate builds from cargo) |
| **egui** | `egui`/`eframe` in Cargo.toml | none |
| **Iced** | `iced` in Cargo.toml | none |
| **wxWidgets** | `wxWidgets`/`wxPython` in manifests | `wxwidgets` (`wx-config`) |
| **FLTK** | `fltk` in CMake/meson | `fltk` (pkg-config) |
| **SDL3** | `SDL3`/`sdl3` in CMake/meson/Cargo | `sdl3` (pkg-config) |
| **Dear ImGui** | `imgui` in CMake/Cargo | none (vendored source is the norm) |

Build rails: these are ordinary project checks - `cmake` + `ninja`, `meson` + `ninja`, `cargo
build`, `pnpm build`. CodeDen runs the project's checks, not a toolkit-specific builder.

Distribution: a GTK/Qt desktop app is packaged as Flatpak (runtime), AppImage (bundled), deb/rpm
(distro dependency) or Snap - see the packaging table. Cross-distro desktop packaging is exactly
that table; nothing toolkit-specific is added.

## Part 2: eBPF and observability

- **Detection only**: `bpftrace`, `bpftool`, `libbpf` (pkg-config), kernel BTF
  (`/sys/kernel/btf/vmlinux`) and the effective capability mask (`CapEff`).
- **The honest state**: most dev boxes cannot load BPF programs. Without `CAP_BPF`/`CAP_PERFMON`
  (or root), the `cap-bpf` probe is `missing` and the report says eBPF is unavailable. CodeDen
  never elevates privileges silently.
- **One-liners are user-run**: a `bpftrace -e '...'` command goes through the session's approval
  rails like any other command. Templates go in the project (a script under `scripts/`), not in
  CodeDen.
- **Licensing**: bpftrace is GPL-2.0. It is an external tool CodeDen detects and documents; none
  of its code is bundled.
- **BTF is the CO-RE gate**: no BTF means no portable BPF program, whatever the kernel version.

## Part 2: io_uring

- **Detection**: kernel support (from `uname -r`), `/proc/sys/kernel/io_uring_disabled`, `liburing`
  (pkg-config), and `io-uring`/`tokio-uring` in the project's manifests.
- **Guidance**: liburing for C/C++, `tokio-uring` or `io-uring` for Rust. Go and Python have no
  native io_uring; epoll/`asyncio` is the portable choice there.
- **Honesty**: sandboxes and seccomp filters often block io_uring. A container that reports
  `io_uring` supported on the host can still fail inside; the probe reflects the host, and the
  matrix note is that a blocked io_uring is an environment fact, not a CodeDen bug.
- **The sysctl**: `kernel.io_uring_disabled` (0 enabled, 1 unprivileged only, 2 everyone) is read
  and reported; CodeDen never changes it.

## Part 2: sandboxing

| Mechanism | Detection | What it means |
|---|---|---|
| **Landlock** | kernel ≥ 5.13 (`wrong-version` below), `landlock` in `/sys/kernel/security/lsm` | unprivileged filesystem/network scoping. Needs `CONFIG_SECURITY_LANDLOCK` and the LSM enabled |
| **seccomp-bpf** | `/proc/sys/kernel/seccomp/actions_avail` lists the actions; `user_notif` in the list means user notification is available | syscall filtering; user notification lets a supervisor answer syscalls |
| **BPF LSM** | `bpf` in the LSM list | programmable LSM hooks (needs `CONFIG_BPF_LSM` and `lsm=...bpf`) |

Landlock's **ABI is queried at runtime** (`landlock_create_ruleset(NULL, 0,
LANDLOCK_CREATE_RULESET_VERSION)`), not read from a file; the kernel document lists up to ABI 12
at the pin date. `/sys/kernel/security/lsm` tells you whether Landlock is active, not which ABI.

### Planned follow-up: a Landlock guardrail for agent sessions

This is **not implemented in this slice**. It is flagged here as a candidate hard guardrail for
untrusted agent execution (in the spirit of #94), to be designed separately:

- should the runner sandbox the agent process itself (self-restriction) or wrap each tool call?
- which paths stay writable - the worktree, the temp folder, package caches, CodeDen's own state,
  terminal sockets - and which become read-only or invisible (the rest of the home, credentials)?
- how does a build tool that needs `~/.cargo` or `~/.npm` get its cache without opening the home?
- what happens on a kernel without Landlock (pre-5.13): refuse untrusted sessions, or degrade with
  a visible warning?
- do network restrictions (Landlock TCP since ABI 4) fit the provider connections?
- how is a denial reported - `EACCES` in the tool output, or a denied-action event in the session?
- Windows and macOS have no Landlock: is the guardrail Linux-only, and what is the parity story?
- tests: a fake policy, plus an integration check that a write outside the worktree fails.

## Part 2: TUI frameworks

- **Project signals**: `ratatui`, `cursive` (Rust), `bubbletea` (Go), `textual` (Python), `ink`
  and `opentui` (JS/TS), `Terminal.Gui` (.NET), `ncurses` (C/C++).
- **Host probe**: `ncursesw` via pkg-config.
- **Build/test rails**: ordinary project checks (`cargo test`, `go test`, `pytest`, `pnpm test`).
- **The run surface** is CodeDen's embedded terminal (xterm.js): a TUI runs in the session's
  terminal panel like any other command. No display server is needed for a TUI - that is why the
  session probe is not a reason for TUI projects.

## Part 2: system integration

Detected, never modified: each row is a `--version` probe.

| Area | Probe | Guidance |
|---|---|---|
| Printing | `cups` | apps talk to CUPS over IPP; test with `lp`/`lpstat` |
| Network | `networkmanager` (`nmcli`) | `nmcli` for state, portals for settings |
| Power | `upower` | read battery/AC state, never change policy |
| Input | `libinput` | Wayland compositors own input; X11 uses libinput too |
| Video capture | `v4l2` (`v4l2-ctl`) | permission on `/dev/video*` matters more than the package |
| Audio | `alsa`, `pipewire` (`wpctl`) | PipeWire is the desktop default; ALSA is the kernel layer |
| Services | `systemd`, `udev` | units in the project are documented, not installed |
| Auth | `polkit` | privileged D-Bus calls go through polkit agents |
| IPC | `dbus` | portals and services are D-Bus; `busctl` inspects them |

CodeDen does not install services, enable units, write udev rules or restart daemons. A project
that needs one documents it (`README`, a unit file in the repo) and the user installs it.

## Part 2: i18n

- **Detection**: `msgfmt` (gettext), `intltoolize` (intltool), `pybabel` (Python Babel);
  `gettext` in Cargo.toml; `.po`/`.pot` files and `.desktop.in` files in the project.
- **Build**: `msgfmt --check` compiles catalogs; `msgmerge` updates them; the project's own build
  rule does it.
- **Test guidance**: run the app with `LC_ALL=pt_BR.UTF-8` (or your locale) to see the translated
  UI; `LANG=C` proves the untranslated fallback. Missing locales are installed by the user.
- **`.desktop` files**: translate `Name`, `Comment` with the `Name[pt_BR]=` keys (intltool or
  gettext keyword markers), and validate with `desktop-file-validate`.

## Part 2: accessibility

- **Detection**: AT-SPI2 (`atspi-2` via pkg-config), `orca` (screen reader), `accerciser`
  (inspector).
- **AT-SPI2** is the D-Bus-based accessibility bus; GTK and Qt expose their widgets through it.
  A GUI test can use `atspi` to read the accessibility tree.
- **Guidance**: label widgets, set accessible names/roles, support keyboard navigation, respect
  reduced motion. Orca is the practical test: turn it on and try the app. Detection is presence
  only; CodeDen cannot judge your app's accessibility.

## Part 2: release engineering

- **Detection**: `lintian` (deb), `rpmlint` (rpm), `dpkg-shlibdeps` (deb runtime deps), `gpg`
  (signature verification).
- **CI template gates** (your repository, run in CI): build → lint → signature check → publish.
  The deb gate is `lintian ../*.changes`; the rpm gate is `rpmlint *.rpm` plus `rpm -Kv`; the
  generic gate is `gpg --verify` against the release checksum file.
- **Keys are yours.** CodeDen never generates, stores or uses a signing key beyond the secret
  patterns the product already has. A `gpg` probe means "gpg is installed", not "CodeDen signs".

## Part 2: virtualization and containers

Presence and version only. CodeDen creates no container or VM in this slice.

| Tool | Probe | Use |
|---|---|---|
| Docker | `docker` (+ daemon state) | the common container runtime |
| Podman | `podman` | daemonless containers, rootless |
| Buildah | `buildah` | build images without a daemon |
| Skopeo | `skopeo` | inspect/copy images between registries |
| QEMU | `qemu` | full-system emulation; needs `/dev/kvm` for speed |
| libvirt | `libvirt` (`virsh`) | manage VMs |
| LXC | `lxc` | system containers |
| Bubblewrap | `bubblewrap` | unprivileged sandboxing (Flatpak's tool) |
| proot-distro | `proot-distro` | userspace chroot without root (Termux-style) |
| gVisor | `gvisor` (`runsc`) | a userspace kernel for sandboxed containers |
| Firecracker | `firecracker` | microVMs |

`/dev/kvm` is checked as a path (read-only). gVisor and Firecracker are marked **external/niche**:
they are real options, not something the matrix needs.

## Hosts that are not Linux

Detection runs on a Linux host. On Windows or macOS the report is `host: other` with the reason
`host-not-linux`, and nothing is probed. To work on the Linux pipeline anyway:

- **WSL2** (Windows): a real Linux kernel under Windows; systemd works in recent WSL versions.
  Run CodeDen inside the distro, or point the project at a WSL path.
- **Docker/Podman Desktop** (Windows/macOS): run a distro container and mount the project.
- **Remote runner**: a Linux machine or VM over the existing runner transport.

The tools' version output inside WSL or a container is what detection reports when CodeDen runs
there; nothing is inferred from the Windows side.

## Bounded detection in the product

Settings → Linux toolchain reads one report per project, cached per project folder until
Refresh. Each probe is a single exec with a 5 s timeout (the Docker daemon check included), and
every probe lands in one of the named states:

| State | Meaning |
|---|---|
| `ok` | The tool answered (or the kernel feature is present and enabled) |
| `missing` | Not installed, not readable, or not in the kernel |
| `wrong-version` | Installed but older than the feature needs (kernel below 5.13 for Landlock) |
| `not-running` | Installed but its service/session is down (Docker daemon, display session, io_uring disabled by sysctl) |
| `skipped` | Not probed (the host is not Linux) |

A report carries: the host distro (`family`, `id`, `name`, `version`), the package manager, the
kernel, the project markers and toolkit signals, the probes, the verdict
(`ready`/`partial`/`unavailable`) and named reasons. `ready` means: a Linux host, a known distro, a
package manager, a C compiler and make. Everything else is `partial` with reasons saying what is
missing.

Probe count on a Linux host: **73** - 63 version probes plus docker, session, io_uring,
io-uring-sysctl, btf, cap-bpf, seccomp, bpf-lsm, landlock and kvm.

Project signals: 24 dependency patterns across Cargo.toml, package.json, pyproject.toml,
requirements.txt, go.mod, CMakeLists.txt and meson.build, plus 6 artifact kinds (`.ui`, `.qml`,
`.blp`, `.po`, `.pot`, `.desktop.in`).

## Testing and profiling

- `ctest` / `meson test` run the project's tests; `valgrind` checks memory and races
  (`valgrind --tool=helgrind` for threads).
- `perf` (kernel tools) and `bpftrace` are the profilers when the capabilities allow it; the
  eBPF section says when they don't.
- `strace` is the syscall view; it is not in the probe set (it is nearly always available).
- A GUI test on a headless box: `xvfb-run` for X11-only holdouts, or a real Wayland compositor
  (e.g. a nested one) for Wayland.

## Version control

Git is the version control for every row; `git` is not probed because CodeDen itself cannot run
without it. Packaging repositories (debian/, PKGBUILD, spec) live in the same repository as the
source unless you split them deliberately - one commit with the source change and its packaging
change is easier to bisect.

## AI boundaries and security

- An agent may read, build and test in the project; it may not install system packages, change
  system services or add repositories on its own. Those commands go through approval.
- Secrets (signing keys, store tokens, `~/.netrc`, `gh` tokens) never enter the project or a
  transcript. The secret store is the only place CodeDen keeps them.
- `sudo` is a user decision: an agent that proposes it is proposing a privileged action the user
  must approve.
- The probes are read-only by construction: `--version`, `info`, reading `/proc`/`/sys` and
  capped project files.

## Verified versions (2026-12-18)

Checked against primary sources on the pin date. "Latest" moves: re-check before copying.

| Thing | Verified value | Source |
|---|---|---|
| Kernel, stable | **7.3.9** (2026-12-14); mainline **7.4-rc7** | kernel.org |
| Kernel, longterm | **6.18.68**, **6.12.122**, **6.6.165**, **6.1.195** | kernel.org |
| Debian stable | **13 "trixie"**, point release **13.8** (2026-11-21) | debian.org/releases |
| Ubuntu releases | **26.04 LTS** ("Resolute Raccoon") and **26.10**; 26.04.1 point release | releases.ubuntu.com |
| Fedora | **Fedora Linux 45** | fedoraproject.org |
| Alpine | **3.25.1** (released 2026-12-15) | alpinelinux.org/downloads |
| NixOS / Nix | NixOS **26.11**; Nix **2.36.0** | nixos.org/download |
| openSUSE | **Leap 16.1**, **Leap Micro 6.2**, Tumbleweed (rolling) | get.opensuse.org |
| Arch | rolling release, no version pin | archlinux.org (rolling by design) |
| GTK | stable **4.24.2**; unstable 4.25.1; old stable **3.24.52** | gtk.org |
| Qt | **Qt 6** is the documented framework | doc.qt.io |
| Landlock ABI | up to **ABI 12** documented | docs.kernel.org/userspace-api/landlock |
| GNOME X11 session | disabled by default in **GNOME 49**; removed in **GNOME 50** (2026-03-18) | GNOME 49 release notes; GNOME X11 removal FAQ; release.gnome.org/50 |
| Plasma X11 session | removed in **Plasma 6.8** (2026-10-14); 6.7 last | kde.org/announcements/plasma/6/6.8.0 |
| Ubuntu X11 session | dropped in **25.10**; 26.04 LTS is Wayland-only for the Ubuntu Desktop session | documentation.ubuntu.com release notes 26.04 |
| Fedora X11 session | GNOME X11 packages removed in **Fedora 43**; `kwin-x11` removed with Plasma 6.8 on 44/45 | fedoraproject.org/wiki/Changes/WaylandOnlyGNOME |
| RHEL 10 X.Org server | **removed**; X11 apps via Xwayland | docs.redhat.com RHEL 10 release notes |

### Unverified register

Not checked against a primary source in this session. Treat as claims, not facts:

| Claim | Why unverified |
|---|---|
| io_uring first kernel (**5.1**) | No fetched page states it; the io_uring man pages document features per version (5.4+) without the first version |
| `kernel.io_uring_disabled` first kernel (commonly cited as 6.6) | Not checked; the probe reads the knob where it exists |
| eBPF first kernel (3.18) and BTF's (5.2) | Not fetched; the probe reports BTF presence rather than a version |
| seccomp `user_notif` first kernel (5.0) | Not fetched; detection reports whether the running kernel lists the action |
| Qt patch release | doc.qt.io shows Qt 6 documentation; the current patch number was not read |
| Per-distro package names in the matrix | Conventional names; not checked against each release's package index |
| Snap support on Fedora / NixOS | Not checked; the probe reports whether `snapcraft` is installed |
| AppImage FUSE requirement | AppImages commonly need FUSE; not checked against appimage docs in this session |
| Landlock ABI per kernel version | The kernel doc documents ABIs, not the kernel that introduced each; query the running kernel |
| Distro kernel versions | Each distro's kernel moves with its point releases; not pinned here |

## Brief claims corrected

- **"Landlock ABI via `/sys/kernel/security/lsm`"**: that file says whether the Landlock LSM is
  active, not its ABI. The kernel document is explicit: read the ABI with
  `landlock_create_ruleset(NULL, 0, LANDLOCK_CREATE_RULESET_VERSION)` at runtime. Detection reports
  the LSM state and the kernel version; it does not claim an ABI.

## Real counts

- Matrix: **6 distros × 6 stages = 36 cells**.
- Packaging formats: **6** (deb, rpm, AppImage, Flatpak, Snap, pacman), each with a verify gate.
- Detection: **73 probes** per Linux-host report; **24** dependency signal patterns; **6** artifact
  signal kinds; **16** probe groups.
- Part 2 areas: **10** (GUI toolkits, eBPF, io_uring, sandboxing, TUI, system integration, i18n,
  accessibility, release engineering, virtualization).
- X11-session cutovers verified: **5** projects (GNOME, KDE, Ubuntu, Fedora, RHEL).
