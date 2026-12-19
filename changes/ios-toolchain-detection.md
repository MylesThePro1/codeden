---
section: added
---

- **iOS toolchain detection and coverage matrix.** Settings → iOS toolchain probes this computer with bounded commands (Xcode/xcodebuild, Swift, xtool, the darwin Swift SDK, SourceKit-LSP, lldb, x86Sim/Simbox, usbmuxd/usbipd, signing identities, Xcode resource tools, Instruments, WSL - checking inside WSL when a tool is missing natively) and reports all 14 development stages with named states and exact reasons. `docs/ios-toolchain.md` is the stage × host matrix, with verified versions and what CodeDen will never do for you (install Xcode, download an SDK, sign in to Apple, bundle x86Sim).
