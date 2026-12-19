# Embedded and niche toolchain

How CodeDen works with embedded and niche development: smart TVs, OpenWrt routers,
Raspberry Pi 5, ONVIF cameras, Matter/Thread/Zigbee/Z-Wave IoT, and the long tail (3D
printing, drones, SDR, e-ink, ROS 2, ESP32/Zephyr, home-lab self-hosting).

This document is the contract. It says what CodeDen supports itself, what it only guides
you through, what is planned, and what it cannot do yet and why. Platform SDKs move
quickly: treat every version as "check the primary source before you copy it".

**Verified on 2026-12-18** against the sources named in each row. Anything the brief
supplied that could not be checked is marked **unverified** and is not presented as fact.

Tracked in [MylesThePro1/codeden#332](https://github.com/MylesThePro1/codeden/issues/332).

## Boundaries

Documentation and code generation only. CodeDen does not flash, pair, discover devices on
a network, or automate anything device-facing; the owner performs device actions. No SDK,
firmware, emulator image or vendor tool is bundled or downloaded by CodeDen.

## The matrix

Status values:

- **supported** - CodeDen does it in this slice, or the repository now ships the code to.
- **external** - the tool or service does it; CodeDen documents the workflow and gets out
  of the way. Not a CodeDen feature.
- **planned** - designed, not in this slice.
- **unavailable** - blocked; the blocker is named.

### H.1 Smart TVs

| # | Platform | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 1 | Samsung Tizen TV | **external** | Verified from Samsung's developer docs: Tizen Studio, the `tizen` CLI and `sdb` device tooling, plus a TV emulator. No Tizen toolchain on this box. |
| 2 | LG webOS TV | **external** | Verified from LG's developer docs: webOS CLI and webOS Studio, a simulator, and the Developer Mode app. The older webOS TV CLI (`ares-*`) is deprecated since March 2024. |
| 3 | Roku | **external** | BrightScript + SceneGraph; primary docs at developer.roku.com (verified). No Roku tooling on the box. |
| 4 | Android TV / Google TV | **external** | Android SDK + Gradle + `adb`; see the Android toolchain slice. **Unverified** this pass. |
| 5 | Fire TV (Fire OS) | **external** | Android-based; `adb` workflow. **Unverified** this pass. |
| 6 | Fire TV (Vega OS) | **external** | Vega SDK 2.0 / OS 2.0 (GA): Vega CLI, Vega Studio (VS Code), Vega Virtual Device, VDA utility. Verified from Amazon's developer docs. |
| 7 | Apple TV (tvOS) | **external** | Xcode + tvOS SDK and simulator. **Unverified** this pass; requires macOS. |
| 8 | Vizio SmartCast | **external** | HTML5 apps in Chromium. Developer portal verified at developer.vizio.com (SSO sign-in); no emulator per third-party integration docs. Developer-mode whitelisting is the documented test path. |
| 9 | Titan OS | **external** | HTML5 apps with the npm `@titan-os/sdk`; DevView tooling; no emulator. Verified from docs.titanos.tv. |
| 10 | TiVo | **external** | **Unverified**: no primary developer documentation checked yet. |
| 11 | "V" | **external** | **Likely VIDAA OS, now branded V**: vidaa.com points visitors to v-home.com. The mapping is inferred from that banner, not confirmed by the owner. |
| 12 | Remote/focus navigation, media playback, DRM, store rules | **external** | Per-platform guidance documented; no device actions. |

### H.2 Routers (OpenWrt)

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 13 | OpenWrt 25.12 series | **external** | Verified stable series: 25.12.0 released 2026-03-05, latest service release seen 25.12.6 (2026-10-18). |
| 14 | Package manager | **external** | 25.12 switched from `opkg` to `apk`; the opkg-to-apk cheatsheet is the documented bridge. |
| 15 | UCI configuration | **external** | Documented `uci` workflow; the owner applies it on the router. |
| 16 | LuCI | **external** | Documented web UI use, including attended sysupgrade (`owut`). |
| 17 | SQM | **external** | Documented `sqm-scripts` / LuCI SQM setup. |
| 18 | WireGuard | **external** | Documented `wireguard-tools` + UCI setup. |
| 19 | uqmi | **external** | Documented QMI modem tooling. |
| 20 | Firmware build / ImageBuilder | **external** | Documented; not checked on this box (no OpenWrt build tree). |
| 21 | SSH into the router | **unavailable in this slice** | Device-facing action; the owner connects. |
| 22 | Flashing / sysupgrade | **unavailable in this slice** | Flashing is an owner action by the boundary above. |

### H.3 Raspberry Pi 5

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 23 | OS image and headless setup | **external** | Documented; **unverified** this pass. Flashing the card is the owner's. |
| 24 | GPIO | **external** | Documented; **unverified** this pass. |
| 25 | Camera | **external** | Documented; **unverified** this pass. |
| 26 | PCIe | **external** | Documented; **unverified** this pass. |
| 27 | Cooling | **external** | Documented; **unverified** this pass. |

### H.4 Cameras (ONVIF)

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 28 | ONVIF profiles | **external** | Verified current profiles: A, C, D, G, M, S, T. Q is deprecated (since 2022-04-01); V is a release candidate. See the correction below. |
| 29 | RTSP and HTTPS streams | **external** | Documented client-side viewing; `ffmpeg` is present on this box. No device actions. |
| 30 | H.265 | **external** | Documented; Profile T covers H.264/H.265. |
| 31 | ONVIF Device Test Tool | **external** | Documented; **unverified** presence. |
| 32 | Network discovery / pairing | **unavailable in this slice** | Discovery is a device-facing action. |

### H.5 IoT

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 33 | Matter | **external** | Verified: 1.6 released 2026-06-17; 1.6.1 current spec; SDK v1.6.1.0 current. |
| 34 | Thread | **external** | Verified: 1.4 released 2024-09-04; 1.4.1 current spec. |
| 35 | Zigbee | **external** | Verified: Zigbee 4.0 announced 2025-11-18. |
| 36 | Z-Wave Long Range | **external** | Verified: star topology, up to 4,000 nodes, ~1.5 mile range, 700/800 series, S2 mandatory. |
| 37 | Home Assistant | **external** | Documented; **unverified** this pass. |
| 38 | Mosquitto | **external** | Documented; **unverified** this pass. |
| 39 | Flashing / pairing / commissioning devices | **unavailable in this slice** | Device-facing actions; the owner performs them. |

### H.6 Niche

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 40 | 3D printing slicers and Klipper | **external** | **Unverified** this pass. |
| 41 | PX4, ArduPilot, MAVLink | **external** | **Unverified** this pass. |
| 42 | SDR | **external** | **Unverified** this pass. |
| 43 | E-ink | **external** | **Unverified** this pass. |
| 44 | ROS 2 | **external** | **Unverified** this pass. |
| 45 | ESP32 and Zephyr | **external** | **Unverified** this pass. |
| 46 | Home-lab self-hosting | **external** | **Unverified** this pass. |

### H.8 Testing

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 47 | Emulators and simulators | **external** | Verified example: the Vega Virtual Device. Per-platform availability is otherwise **unverified**. |
| 48 | Static analysis and protocol schema validation | **external** | Documented per platform; nothing bundled. |
| 49 | Golden files | **external** | Documented; the project owns its fixtures. |
| 50 | Live device automation | **unavailable** | Excluded by the boundaries above. |

## Verified anchors (2026-12-18)

| Claim | Verified value | Primary source |
|---|---|---|
| OpenWrt 25.12 | Stable series; 25.12.0 on 2026-03-05 ("Dave's Guitar"), 25.12.6 latest seen; apk replaces opkg; gcc 14.3.0, musl 1.2.5, glibc 2.41, binutils 2.44, Linux 6.12.71 | openwrt.org release notes, openwrt-announce |
| ONVIF profiles S/T/G/M/V/Q/A/C | A, C, D, G, M, S, T current; Q deprecated 2022-04-01; V release candidate | onvif.org/profiles |
| Matter 1.5/1.6 | 1.6 released 2026-06-17; 1.6.1 current; SDK v1.6.1.0 | csa-iot.org, project-chip/connectedhomeip |
| Thread 1.4 | Released 2024-09-04; 1.4.1 current | threadgroup.org |
| Zigbee 4.0 | Announced 2025-11-18; backward compatible with 3.0 | csa-iot.org |
| Z-Wave LR | Star topology, 4,000 nodes, ~1.5 mile range, 700/800 series, S2 | z-wavealliance.org |
| Fire OS + Vega | Vega OS 2.0 and SDK 2.0 GA; Vega CLI, Vega Studio, Virtual Device | developer.amazon.com/docs/vega |
| Titan | Titan OS S.L. Linux-based TV OS; HTML5; `@titan-os/sdk`; DevView | docs.titanos.tv |
| Roku | BrightScript + SceneGraph | developer.roku.com |
| Tizen | Tizen Studio, `tizen` CLI, `sdb`, TV emulator | developer.samsung.com/smarttv |
| webOS | webOS CLI + webOS Studio, simulator, Developer Mode app; old webOS TV CLI deprecated 2024-03 | webostv.developer.lge.com |
| Vizio | Developer portal (SSO); SmartCast HTML5 apps | developer.vizio.com |
| VIDAA / V | VIDAA OS; vidaa.com now points to the V brand (v-home.com) | vidaa.com |

## Corrections to the brief

- **ONVIF**: the brief lists `S/T/G/M/V/Q/A/C`. D is missing from the list, Q has been
  deprecated since 2022-04-01, and V is still a release candidate.
- **Matter**: the brief says 1.5/1.6; 1.6.1 is the current specification.
- **Thread**: the brief says 1.4; 1.4.1 is the current specification.
- **OpenWrt 25.12**: confirmed as the current stable series (not a pre-release).
- **"V" (Smart TVs)**: most likely VIDAA OS, which now brands itself V (vidaa.com
  points to v-home.com). The mapping is inferred from that banner, not confirmed by the
  owner.

## Unverified register

| Row | Why unverified |
|---|---|
| Android TV, Apple TV, TiVo | Not checked against primary sources yet; no toolchain installed here. |
| "V" mapping | Inferred from vidaa.com's banner only; the owner has not confirmed it. |
| Home Assistant, Mosquitto | Not checked yet. |
| Raspberry Pi 5 rows | Not checked yet. |
| Niche rows | Not checked yet. |
| Emulators per platform | Only the Vega Virtual Device was verified. |

## Box check (read-only, 2026-12-18)

- **Not on PATH**: `adb`, `tizen`, `ares`, `roku`, `bitbake`, `chip-tool`, `otbr`,
  `openwrt`, `onvif`, `docker`, `zigbee2mqtt`, `mosquitto`, `klipper`, `ros2`, `px4`,
  `zephyr`, `idf.py`, `esptool`, `arduino-cli`, `platformio`, `repo`, `7z`.
- **Present**: `ffmpeg` 8.1.1, Python 3.13, Node, `wsl.exe`, `git`, `curl`.
- No installs were made and no devices were contacted.
