# iOS/macOS toolchain

How CodeDen works with iOS, iPadOS and macOS app projects: Swift packages, Xcode projects,
the Swift toolchain on Windows/Linux/WSL, `xtool` as a cross-platform Xcode replacement,
simulators, device deployment, signing, archiving, App Store Connect, CI and Instruments.

This document is the contract. It says what CodeDen supports itself, what it only guides
you through, what is planned, and what it cannot do yet and why. It is maintained as
slices land: the detection slice in this repository already reports the states named
below, and the matrix is updated in the same pull request as any later slice.

**Verified on 2026-12-18** against the sources named in each row. Anything that could not
be checked is marked **unverified** and is not presented as fact. Versions move: treat
every number as "check the primary source before you copy it".

## The matrix

Status values (the owner's four, plus `n/a`):

- **supported** - CodeDen does it in this slice, or the repository ships the code to.
- **external-tool** - the tool or service does it; CodeDen documents the workflow and gets
  out of the way. Not a CodeDen feature.
- **planned** - designed, not in this slice.
- **unavailable** - blocked on that host; the exact blocker is named.
- **n/a** - the stage does not apply to that host.

Host columns:

- **win32** - native Windows, no WSL involved.
- **WSL** - a Linux distribution under WSL 2 on Windows.
- **linux** - native Linux.
- **darwin** - macOS.

| # | Stage | win32 | WSL | linux | darwin |
|---|---|---|---|---|---|
| 1 | **Toolchain detection/version** (Swift, xtool, Xcode SDK, SourceKit-LSP) | **supported** - swift, xtool, WSL presence and the darwin SDK inside WSL (this slice) | **supported** - swift, xtool, `swift sdk list`, SourceKit-LSP, lldb | **supported** - same probes natively | **supported** - xcodebuild/CLT state, swift, Xcode's SDK |
| 2 | **Project discovery** (SwiftPM, `.xcodeproj`, `.xcworkspace`) | **supported** - marker scan | **supported** - marker scan | **supported** - marker scan | **supported** - marker scan + `xcodebuild -list` |
| 3 | **Editing/diagnostics** (SourceKit-LSP) | **planned** - LSP binary detected, editor rail planned | **planned** - same | **planned** - same | **planned** - Xcode's editor is external |
| 4 | **Build** (debug/release, schemes, destinations) | **unavailable** - blocker: no native iOS SDK/Swift SDK; use WSL | **external-tool** - xtool (needs Swift + darwin SDK from your Xcode.xip) | **external-tool** - xtool | **external-tool** - xcodebuild |
| 5 | **Test** (`swift test`, XCTest, `xcodebuild test`) | **unavailable** - blocker: XCTest needs a simulator or device; host `swift test` only if Swift for Windows is installed | **external-tool** - `swift test` logic tests; XCTest via xtool unverified | **external-tool** - same | **external-tool** - `xcodebuild test` / `swift test` |
| 6 | **Simulator** (x86Sim, Simbox, simctl) | **external-tool** - x86Sim/Simbox inside WSL, user-installed | **external-tool** - x86Sim (GPL-3.0) or Simbox (MIT); never bundled | **external-tool** - same | **external-tool** - the Simulator ships with Xcode |
| 7 | **Device deploy** (usbmuxd/usbipd, install) | **external-tool** - usbipd-win or Apple Devices relay, xtool in WSL | **external-tool** - xtool + usbmuxd, USB passthrough | **external-tool** - xtool + usbmuxd | **external-tool** - Xcode / devicectl |
| 8 | **Signing** (identity, provisioning, entitlements) | **external-tool** - via xtool in WSL | **external-tool** - xtool sign and its identity store | **external-tool** - xtool sign (or rcodesign) | **external-tool** - Xcode, codesign, keychain |
| 9 | **Debugging** (lldb) | **planned** - lldb detected, debugger surface planned | **planned** - same | **planned** - same | **planned** - Xcode's debugger is external |
| 10 | **Storyboards/XIB + assets** (ibtool/actool) | **external-tool** - via WSL; support is in flux | **external-tool** - Apple's tools are Mac-only; third-party stand-ins exist (unverified) | **external-tool** - same | **external-tool** - Apple's ibtool/actool ship with Xcode |
| 11 | **Archive + IPA export, export compliance** | **unavailable** - blocker: xcodebuild is macOS-only | **unavailable** - blocker: no verified xtool archive/export | **unavailable** - same | **external-tool** - `xcodebuild archive` / `-exportArchive` |
| 12 | **App Store Connect upload, processing, TestFlight** | **external-tool** - official REST/JWT API; uploader you provide | **external-tool** - same | **external-tool** - same | **external-tool** - altool/Transporter |
| 13 | **CI parity** (GitHub Actions macOS/Linux) | **external-tool** - prefer Ubuntu/macOS runners (WSL on a Windows runner is unverified) | **external-tool** - run the Linux steps on Ubuntu runners | **external-tool** - Ubuntu runners with xtool | **external-tool** - macOS runners |
| 14 | **Profiling/Instruments** | **unavailable** - blocker: Instruments is macOS-only | **unavailable** - same | **unavailable** - same | **external-tool** - Instruments / xctrace |

CodeDen's own contribution to the matrix is the detection column: the report behind
Settings → iOS toolchain names each stage's state on the machine it runs on.

## CodeDen's own detection (supported)

`GET /api/toolchain/ios` probes the host with bounded commands, caches the host answer
until you refresh, and re-reads project markers every time:

| Probe | Command | Bounded by |
|---|---|---|
| Xcode / xcodebuild | `xcodebuild -version` (macOS only) | 10 s |
| Swift | `swift --version` | 10 s |
| xtool | `xtool --version` | 10 s |
| darwin SDK | `swift sdk list`, where Swift was found | 10 s / 20 s (WSL) |
| SourceKit-LSP | `sourcekit-lsp --version` | 10 s / 20 s (WSL) |
| lldb | `lldb --version` | 10 s / 20 s (WSL) |
| Simulator orchestrators | `x86sim --version`, `simbox --version` (one loop in WSL) | 10 s / 20 s (WSL) |
| usbmuxd | `usbmuxd --help` | 10 s |
| usbipd-win | `usbipd --version` (Windows only) | 10 s |
| Signing identities | `security find-identity -v -p codesigning` (macOS only) | 10 s |
| Resource tools | `xcrun -f ibtool`, `xcrun -f actool` (macOS only) | 10 s |
| Instruments | `xcrun -f xctrace` (macOS only) | 10 s |
| WSL presence | `wsl -l -q` (Windows only) | 10 s |

On Windows, a tool missing natively is checked inside the default WSL distribution
(`wsl -e sh -c 'command -v <tool> ...'`). Nothing is installed, downloaded, signed into or
launched. A missing tool is a reason in the report, never an error.

The combined verdict (`iosBuild`) is one of:

- `xcode` - `xcodebuild -version` works: a Mac with a full Xcode. The only path with the
  Simulator and Xcode's archive/export.
- `xtool` - xtool is on this host or in WSL: SwiftPM builds and signing, without Xcode's
  Simulator or archive path.
- `swift-only` - only the Swift toolchain: it compiles for the host, not iOS (no iOS SDK).
- `unavailable` - none of them was found.

Each of the 14 stages is reported with a state (`ready`, `partial`, `missing`,
`external`, `planned`, `unavailable`) and named reasons. The reason codes are stable:
`not-macos`, `xcode-missing`, `xcode-command-line-tools`, `xcode-broken`, `swift-missing`,
`xtool-missing`, `sdk-missing`, `sourcekit-lsp-missing`, `lldb-missing`,
`simulator-missing`, `usbmuxd-missing`, `usbipd-missing`, `signing-identity-missing`,
`xcode-resource-tools-missing`, `instruments-missing`, `wsl-missing`, `wsl-no-distro`,
`tools-only-in-wsl`, `project-markers-missing`, `external-tool`, `planned-surface`,
`unverified`.

The Xcode probe has its own states: `xcode`, `command-line-tools` (no iOS SDK, no
Simulator), `broken` (license, damaged install) and `not-found`. Tool probes record
`found`, a version line and `source` (`native` or `wsl`); xtool, SourceKit-LSP, lldb and
Simulator versions are kept as the first printed line because their exact output formats
are **unverified**.

**On this machine at check time (2026-12-18):** WSL is present with default version 2 but
has **no installed distribution** (`wsl -l -q` is empty), and `swift`, `xcodebuild` and
`xtool` are not on the Windows PATH. The verdict is `unavailable`, with `not-macos`,
`swift-missing`, `xtool-missing` and `wsl-no-distro`.

## Verified versions (2026-12-18)

Checked against primary sources. "Latest" moves: re-check before copying into a build.

| Thing | Verified value | Source |
|---|---|---|
| xtool latest release | **1.25.1** (2026-12-18); the 2.0 line is pre-release **2.0.0-beta.4** | xtool-org/xtool GitHub releases |
| xtool scope | "Cross-platform Xcode replacement. Build and deploy iOS apps with SwiftPM on Linux, Windows, macOS." The docs describe Linux and **Windows via WSL** | xtool-org/xtool README + `Installation-Linux.md` |
| xtool prerequisites on Linux/WSL | Swift **6.4** toolchain, usbmuxd, an `Xcode.xip` for the SDK | xtool `Installation-Linux.md` |
| Xcode for xtool's SDK step | the docs name **Xcode 27.1** (`Xcode.xip`); 2.0 can use a whole `Xcode.app` (`xtool xcode install`) | xtool docs + developer.apple.com/download |
| Xcode generation | **Xcode 27** (iOS 27 SDK, Simulator); macOS only | developer.apple.com/xcode |
| Swift latest stable | **6.4.4** | swift.org/install/windows |
| Swift on Windows | **Tier 1** platform (SP-0001), host and target; Windows **10.0+**; needs VS 2022 C++ tools + Windows SDK, Python **3.10.x**, Git for Windows, Developer Mode | docs.swift.org Windows + swift.org/install/windows |
| SourceKit-LSP | shipped with the Swift toolchain; supported on every platform that supports Swift's development tools, Windows included | swift.org/platform-support |
| Swift on Linux | official per-distribution toolchains | swift.org/install/linux (named by xtool's docs) |
| x86Sim | **v0.17.0** (2026-12-17), **GPL-3.0-or-later**, Linux x86-64; Windows through **WSL 2**; glibc **2.39+**, kernel 6.11 recommended, 8 GB RAM minimum / 16 GB recommended, 45 GB disk, Vulkan GPU optional | x86sim/x86sim README + releases |
| Simbox | **MIT**, Python 3.12+ CLI, orchestrates x86sim + xtool + a macOS VM; **v0.1.1** published on PyPI (2026-12-11) | anshpay/simbox README + pypi.org/project/simbox |
| WSL commands | `wsl -l -q` (names only), `wsl --status`, `wsl --version`; WSL 2 needs Windows 11 or Windows 10 1903+ | learn.microsoft.com/windows/wsl/basic-commands |
| Apple resource tools | `actool`, `ibtool`, `xcstringstool`, `simctl`, `xcodebuild` ship with Xcode | developer.apple.com Xcode command-line tool reference |
| Apple SDK/simulator licensing | Apple's Xcode and Apple SDKs Agreement restricts SDKs and simulators to **Apple-branded hardware**; building iOS from Linux/Windows is outside that grant (as x86Sim's and xtool guides summarise it - read Apple's terms yourself) | developer.apple.com terms, summarised by the x86Sim README |

### Unverified or moving claims

- **The latest Xcode version.** Apple's Xcode page says Xcode 27; xtool's docs name
  Xcode 27.1. The downloads page needs an Apple ID, so the exact current release is
  **unverified**.
- **`xtool --version`, `sourcekit-lsp --version`, `lldb --version`, `x86sim --version`,
  `simbox --version` output formats.** Detection keeps the first printed line. The
  formats are **unverified**.
- **`xcodebuild -version` output on Xcode 27.1.** Detection parses `Xcode <version>`; the
  full output format on the current release is **unverified**.
- **Windows support beyond WSL.** The repository summary says Windows, the installation
  docs say Windows via WSL. Whether a native Windows xtool exists is **unverified**.
- **XCTest through xtool.** xtool's pages cover build, sign, install and Apple Developer
  Services; running XCTest is **unverified**.
- **Workspace and CocoaPods support in xtool.** xtool 2.0 beta advertises building Xcode
  projects; how deep `.xcworkspace` support goes is **unverified**.
- **An xtool archive equivalent.** Whether xtool can produce an `.xcarchive` or an IPA
  for App Store submission is **unverified**; treat `xcodebuild archive` as the Mac path.
- **Linux actool/ibtool stand-ins.** Their output is not Apple's, and an App Store upload
  with AssetKit-compiled catalogs was reported to stay in processing (xtool PR #325). The
  current state is **in flux**.
- **Simulator behaviour and performance on Windows.** x86Sim documents WSL 2; it was not
  run here.
- **WSL on GitHub's Windows runners.** **Unverified**; use Ubuntu or macOS runners.

## 1. Toolchain detection and versions

What CodeDen detects is the table above. What each tool needs:

- **Swift**: swift.org's Windows toolchain needs Visual Studio 2022's C++ tools and
  Windows SDK, Python 3.10.x, Git for Windows and Developer Mode. On Linux it is a
  per-distribution tarball or container image.
- **xtool**: needs a Swift 6.4 toolchain and (for a device) usbmuxd; `xtool setup` logs in
  to Apple with your Apple ID or an API key and extracts the darwin SDK from your
  `Xcode.xip`. In 2.0, `xtool sdk` becomes `xtool xcode` and can use an existing
  `Xcode.app`.
- **Xcode**: from the App Store or the `.xip` on developer.apple.com (Apple ID required).
  The Command Line Tools alone are not Xcode: no iOS SDK, no Simulator.
- **darwin SDK**: `swift sdk list` must include `darwin` (xtool's docs). Without it
  xtool cannot build for iOS.
- **SourceKit-LSP**: ships with Swift; CodeDen detects it but has no editor rail for it
  yet.

## 2. Project discovery

Marker files (top level, read by CodeDen's project probe):

| Shape | Markers |
|---|---|
| Swift package | `Package.swift`, `Package.resolved` |
| Xcode project | `*.xcodeproj/project.pbxproj` |
| Xcode workspace | `*.xcworkspace/contents.xcworkspacedata` (CocoaPods and multi-project workspaces) |
| App bundle config | `Info.plist`, `*.entitlements`, `ExportOptions.plist` |

Honesty about `.xcodeproj`/`.xcworkspace`: CodeDen detects the folders, but building them
is a different stage. On a Mac, `xcodebuild -list -project <file>` / `-workspace <file>`
reads their schemes. Outside a Mac, xtool builds SwiftPM packages; the 2.0 beta also
builds Xcode projects (release notes), with workspace depth **unverified**.

## 3. Editing and diagnostics

- SourceKit-LSP is the diagnostics engine behind Swift editors; it ships with the Swift
  toolchain and CodeDen detects its presence.
- CodeDen's editor rail for it is **planned**: full LSP-in-editor lands only if the rail is
  clean (buffer sync, diagnostics, no background process leaks). Until then, use your own
  editor (VS Code has a Swift extension; Xcode on a Mac).
- There is no CodeDen compiler diagnostics surface in this slice.

## 4. Build

- **Mac, Xcode**: `xcodebuild -workspace App.xcworkspace -scheme App -destination 'generic/platform=iOS' build`
  (or `-project`). Add `-configuration Debug|Release`, `-derivedDataPath`, `-quiet`.
  A destination can be a simulator, a device or generic iOS.
- **Mac, SwiftPM**: `swift build` compiles for macOS, not iOS; an iOS build needs an SDK
  and a destination.
- **Linux/WSL, xtool**: install Swift, usbmuxd (for a device) and xtool, run `xtool setup`
  once, then `xtool dev` in the package. On Windows this happens inside WSL.
- A build is a command like any other: run it yourself or as a project check in
  `.codeden/project.json`. There is no iOS check preset in this slice; project checks
  already stream their output into the session.

## 5. Test

- **SwiftPM**: `swift test` on the host - logic tests that do not need UIKit/SwiftUI
  compile on Windows and Linux. That is the useful cross-platform subset.
- **Xcode**: `xcodebuild test -scheme App -destination 'platform=iOS Simulator,name=<device>'`,
  or `-destination 'platform=iOS,id=<udid>'` for a device.
- **xtool**: host `swift test` for the package. XCTest through xtool is **unverified**;
  UI tests need a simulator.

CodeDen runs whatever test command you put in a project check; it ships no test runner of
its own.

## 6. Simulator

- **macOS**: the Xcode Simulator. `xcrun simctl list devices`,
  `xcrun simctl boot <udid>`, `open -a Simulator`, then `xcrun simctl install/launch`.
  `xcodebuild test` uses it too.
- **Linux/Windows**: Apple ships no Simulator there. Two external projects run Apple's
  own runtimes:
  - **x86Sim** (`x86sim/x86sim`), GPL-3.0-or-later, Linux x86-64, Windows via WSL 2. It
    downloads Apple's runtime from Apple's catalogue itself.
  - **Simbox** (`anshpay/simbox`), MIT, a Python orchestrator over x86Sim/xtool (and a
    macOS VM path). It is not a simulator engine of its own.
- CodeDen **never bundles, installs or redistributes** either one, nor Apple's runtimes.
  Their use off Apple hardware is outside Apple's terms (both projects say so) - read them
  before relying on it.
- The detection probe only reports whether an orchestrator is on PATH; it launches
  nothing.

## 7. Device deployment

- **USB link**: on Linux, `usbmuxd` (part of libimobiledevice). On Windows, `usbipd-win`
  passes the device to WSL, or you relay Windows' Apple Devices service into WSL
  (mirrored networking; see xtool's install note). On macOS, Xcode handles it.
- **Install**: `xtool install` / `xtool dev run` from Linux/WSL, `xcrun devicectl` or
  Xcode from a Mac.
- **Device side**: trust the computer and enable Developer Mode (iOS 16+). A free Apple ID
  can sign for your own device; a paid membership is needed for distribution.

## 8. Signing

- **macOS**: Xcode manages certificates and profiles (automatic signing), or you manage
  them. `security find-identity -v -p codesigning` lists identities;
  `codesign -f -s "Apple Development" --entitlements App.entitlements App.app` signs;
  `codesign --verify --deep --strict App.app` and `codesign -d --entitlements - App.app`
  check. Entitlements must match the provisioning profile.
- **Linux/WSL**: `xtool sign` signs with identities xtool manages after `xtool setup`
  (its own store - CodeDen never reads its credentials). `rcodesign` is another external
  signer named by Linux iOS guides.
- CodeDen does not sign, store certificates or handle your Apple credentials in this
  slice.

## 9. Debugging

- `lldb` ships with the Swift toolchain (and Xcode). CodeDen detects it; an lldb
  integration (attach, breakpoints, variables) is **planned**.
- Attaching to a device build needs Developer Mode and a debug entitlements setup; the
  exact lldb workflow on Windows/Linux is **unverified**.
- Xcode's debugger on a Mac is external.

## 10. Storyboards, XIBs and asset catalogs

- **Mac**: `ibtool` compiles storyboards/XIBs, `actool` compiles `.xcassets`,
  `xcstringstool` handles strings - all ship with Xcode (Apple's tool reference).
- **Linux/WSL**: these are Apple's proprietary tools and do not run there. xtool's
  asset-catalog support is in flux (AssetKit-based PRs; open issue #502), and external
  stand-ins (`omarchy-apple-dev`, `idl`, patched SweetPad) exist with partial coverage.
  Their fidelity is **unverified**, and an App Store upload with a non-Apple-compiled
  catalog was reported to stay in processing.
- The visual Interface Builder editor is **out of scope**: external (Xcode on a Mac; a VS
  Code extension is third-party). CodeDen edits the XML sources as text.

## 11. Archive, IPA export and export compliance

- **Mac**: `xcodebuild archive -scheme App -archivePath build/App.xcarchive`, then
  `xcodebuild -exportArchive -archivePath ... -exportOptionsPlist ExportOptions.plist -exportPath build/export`
  produces the `.ipa`.
- **Export compliance**: App Store Connect asks about encryption; the `Info.plist` key
  `ITSAppUsesNonExemptEncryption` answers it up front. The exact ASC flow is
  **unverified** here.
- **Linux/WSL**: no verified xtool archive/export path, so **unavailable**; the blocker is
  xcodebuild being macOS-only.

## 12. Distribution: App Store Connect, TestFlight

- The official App Store Connect REST API uses JWT authentication (issuer ID, key ID and
  a `.p8` key you generate in App Store Connect). It is the release step, not a CodeDen
  automation: CodeDen never automates Apple ID login.
- Uploads are done by Transporter / `altool` on a Mac, or a third-party uploader from
  Linux/WSL. Which uploader works is **unverified**.
- TestFlight processing, beta groups and App Review are App Store Connect's; the `.ipa`
  must be built and signed first.
- A paid Apple Developer Program membership is required for App Store and TestFlight
  distribution; a free Apple ID signs for a personal device only.
- CodeDen has no upload surface in this slice; if one lands, credentials would go through
  CodeDen's existing secret storage, never a transcript.

## 13. CI parity

Same commands, different runners:

| Local | GitHub Actions runner | Notes |
|---|---|---|
| Mac build/test/archive | `macos-latest` | `xcodebuild`, the Simulator, keychain signing |
| Linux/WSL xtool build/test | `ubuntu-latest` | install Swift + xtool; the Xcode.xip must come from a secret/artifact you provide |
| Windows | `windows-latest` | WSL on the runner is **unverified**; prefer Ubuntu |

The [ios-linux](https://github.com/ios-linux) community's tooling (xtool, darwinkit and
friends) is the reference for the Linux Apple toolchain. Runner images and labels move:
pin the image if a build must be reproducible.

## 14. Profiling and Instruments

- **Mac**: Instruments (GUI) and its CLI `xcrun xctrace` measure CPU, memory, allocations,
  leaks and more against Simulator or device builds.
- **Windows/Linux**: Instruments is macOS-only, so this stage is **unavailable**; the
  blocker is the host OS, not CodeDen. Use logging and `swift test` timings there.

## Honest boundaries

- **The Xcode `.xip` is a manual step.** Downloading it requires your Apple ID and
  license acceptance in a browser. CodeDen never downloads it; it only reads whether
  Xcode/SDK pieces are already installed.
- **x86Sim is GPL-3.0 external-only** (Simbox is MIT, also external). CodeDen does not
  bundle, install, subprocess or redistribute either, nor the Apple runtimes they fetch.
- **No installs, downloads or account creation by CodeDen.** This slice never installs
  Xcode/Swift/xtool, never fetches an SDK, never signs in to Apple, and never creates an
  Apple ID or developer account.
- **A detected toolchain is not a working build.** xtool without its SDK setup, Swift
  without the C++ toolchain on Windows, or Xcode with an unaccepted license all still
  fail at build time. The report names what it found, not what will succeed.
- **Apple's terms still apply.** Apple licenses SDKs and simulators for Apple-branded
  hardware. Non-Mac builds are technically possible, but whether they are permitted is a
  question for Apple's agreements - not something CodeDen decides for you.
- **The Simulator is external and never bundled**; Apple's Simulator is macOS-only.
