---
section: added
---

- **Linux toolchain guidance and detection.** Settings → Linux toolchain detects the host distro and package manager (Debian/Ubuntu, Fedora, Arch, openSUSE, Alpine, NixOS), the build, test, packaging, container, cross-compile, GUI, eBPF, io_uring, sandboxing, TUI, system-integration, i18n, accessibility, release and virtualization tools with bounded, cached probes, and reports named states (`ok`, `missing`, `wrong-version`, `not-running`) with a verdict and reasons. It also reads the project's packaging markers and GUI/TUI toolkit signals from its manifests and UI files. `docs/linux-toolchain.md` documents the distro matrix, packaging formats and verify gates, cross-compilation, Wayland-first GUI guidance (with the verified X11-session cutovers), eBPF, io_uring, Landlock/seccomp/BPF LSM, TUI frameworks, system integration, i18n, accessibility, release engineering and virtualization.
