# Fork master plan: everything mapped

Owner: the SubQ fork. Maintained by the `fork-master-plan` session
(`d7f6d190`). Living document: every source gets a brief, a doc, a session and
a completeness count, and nothing is assumed to be covered just because a
heading exists.

## What this is

One map of every source the fork's agents must handle, so no session starts
cold and no area is missed because it was never written down. A source is
"mapped" when its groups are enumerated, its rows are anchored (a GitHub
repository, or a path in this fork) and every row is either verified or
explicitly unverified with a reason.

## Method

1. **Enumerate**: list the source's groups and every item named in the
   owner's brief.
2. **Anchor**: record the GitHub repository or organisation that defines the
   item, or, for the fork itself, the path in this repository.
3. **Verify**: check each anchor (`gh api repos/<owner>/<name>`); mark it
   `verified`, `unverified` (could not check) or `pending` (brief not
   delivered yet).
4. **Count**: groups covered / groups enumerated, rows verified / rows total,
   per source.
5. **Never guess silently**: every row that could not be verified goes into
   the unverified register with a reason and how to settle it.

## The 11-group enumeration checklist

Source G's brief defines the canonical shape of a toolchain source as 11
groups. Every toolchain source follows it; the source's own brief fills each
group with its items.

1. Engines and runtimes
2. Rendering and graphics
3. DCC and asset formats
4. Middleware and services
5. Optimization budgets
6. Platform specifics
7. CI tiers
8. Version control
9. Testing and profiling
10. AI boundaries
11. Distribution and monetization

## Source index

| Source | Scope | Brief | Session(s) | Status |
| --- | --- | --- | --- | --- |
| A | Agent core and providers | proposed, not delivered | none | repo-derived, brief pending |
| B | Backend and runner | proposed, not delivered | none | repo-derived, brief pending |
| C | Web UI | proposed, not delivered | none | repo-derived, brief pending |
| D | Desktop and mobile | proposed, not delivered | none | repo-derived, brief pending |
| E | Platforms and toolchains | owner | web `665c515e`, linux `c6e7944d`, android `caf5858c`, xtool `eeee66aa` | briefed, docs planned |
| F | Factory and orchestration | proposed, not delivered | none | repo-derived, brief pending |
| G | Full game development pipeline | owner | game `1281e6f2` | mapped in this plan |
| G2 | Roblox pipeline | owner | roblox `…-a4c3` | mapped in this plan |
| G3 | 3D modeling and texturing pipeline | owner | game `1281e6f2` | mapped in this plan |
| G4 | Nintendo platforms | owner | game `1281e6f2` | mapped in this plan |
| G5 | Xbox platforms and cross-toolchain testing | owner | game `1281e6f2` | mapped in this plan |
| G6 | PlayStation platforms | owner | game `1281e6f2` | mapped in this plan |
| H | Everything else: embedded and niche | owner | embedded-niche-toolchain (id not given) | mapped in this plan |
| I | Minecraft server pipeline | owner | minecraft `de185791` | mapped in this plan |
| I2 | Minecraft hosting and autonomous testing | owner | minecraft `de185791` | mapped in this plan |
| I3 | Minecraft prison, PayNow and marketing | owner | minecraft `de185791` | mapped in this plan |
| I4 | Romanica worked reference profile | owner | minecraft `de185791` | mapped in this plan |
| I5 | Romanica website, zero-budget and marketing | owner | minecraft `de185791` | mapped in this plan |
| I6 | Romanica operations | owner | minecraft `de185791` | mapped in this plan |

Sources E, G, G2, G3, G4, G5, G6, H, I, I2, I3, I4, I5 and I6 are the
owner's. A–D and F are proposed here from the fork's own shape so the plan
has a full A–I frame; if the owner's letters differ, only the labels change,
not the content.

## A: Agent core and providers (proposed)

Repo-derived map; the owner's brief for this source has not been delivered.

- **Session lifecycle and turns** — runner start, session boot queue, turn
  loop, interrupts. Anchor: `apps/runner/src/runner.ts`.
- **Provider adapters** — Claude Code, Codex, OpenCode, Cursor, Antigravity,
  generic ACP and the Fake provider. Anchor: `packages/providers/src`.
- **Contracts** — agent events, items, runner protocol, UI WebSocket, persisted
  events, work, factory. Anchor: `packages/contracts/src`.
- **Tools and permissions** — permission levels, risk classifier, approvals.
- **Memory and context** — memory files, compaction, context budgets.
- **Skills, commands and MCP servers**.
- **Subagents and delegation**.
- **Models and routing** — catalog, failover, health.
- **Security** — install token, secrets, agent environment isolation.
- **Testing** — Fake provider, contract round-trips.
- **Docs and release** — `docs/agent-execution.md`, `docs/security.md`.

## B: Backend and runner (proposed)

Repo-derived map; the owner's brief for this source has not been delivered.

- **Server** — Hono entry. Anchor: `apps/server/src/server.ts`.
- **Runner** — process, event journal, lock file, WebSocket protocol server.
  Anchor: `apps/runner/src`.
- **Event log and projections** — SQLite with Drizzle, append-only events.
  Anchor: `apps/server/src/events`, `apps/server/src/db`.
- **UI WebSocket and RunnerClient**.
- **Workspaces and worktrees**.
- **Remote access and remote runners**.
- **GitHub integration**.
- **Security** — token on every request, localhost binding.
- **Testing** — harness, migration chain, sharded suites.
- **Docs** — `docs/architecture.md`, `docs/workspace-lifecycle.md`.

## C: Web UI (proposed)

Repo-derived map; the owner's brief for this source has not been delivered.

- **Shell** — navigation, panels. Anchor: `apps/web/src/components/shell/`.
- **Routes** — lazy pages, TanStack Router and Query.
- **Thread view** and transcript rendering.
- **Composer** — attachments, voice and dictation.
- **Diff, terminal and code editor** — loaded on demand. Anchor:
  `apps/web/src/components/on-demand.tsx`.
- **Browser panel**.
- **Settings and control pages**.
- **Mock client** — in-memory client for development.
- **State and API** — Zustand stores, server client.
- **Accessibility, i18n, theming**.
- **Entry-chunk budgets** — `apps/web/test/entry-chunk.test.ts`.

## D: Desktop and mobile (proposed)

Repo-derived map; the owner's brief for this source has not been delivered.

- **Electron main** — `apps/desktop/src/main/main.ts`.
- **Preload bridge** — `window.codedenDesktop`.
- **Server host** — `apps/desktop/src/server/host.ts`.
- **Packaging and updater** — electron-builder, `latest*.yml`.
- **UI platform adapter** — `apps/web/src/lib/platform-desktop.ts`.
- **Mobile and responsive UI** — touch composer, attachment gallery, dialogs.
- **Desktop end-to-end tests**.
- **Docs** — `docs/desktop.md`.

## E: Platforms and toolchains

Owner's source. Four platforms, each with a session and a planned doc.

### E-web

Session `665c515e`; doc `docs/web-toolchain.md`.

- Part 1: base web toolchain brief.
- **Part 2**: Figma MCP, DTCG design tokens and Style Dictionary, animation,
  3D, charts, forms, state management and API layers.

### E-linux

Session `c6e7944d`; doc `docs/linux-toolchain.md`.

- Part 1: base Linux toolchain brief.
- **Part 2**: GUI toolkits, eBPF, io_uring, Landlock and seccomp, TUI
  frameworks, Wayland, i18n, accessibility, release engineering and
  virtualization.

### E-android

Session `caf5858c`; doc `docs/android-toolchain.md`.

### E-xtool

Session `eeee66aa`; doc `docs/xtool-toolchain.md`. iOS toolchain on Windows
via xtool.

## F: Factory and orchestration (proposed)

Repo-derived map; the owner's brief for this source has not been delivered.

- **Intake** — issues, project factory, specs.
- **Roles** — PM, orchestrator, scout, builder, reviewer.
- **Merge gates** and CI decisions.
- **Budgets and limits** — per item, daily counters, digest.
- **Work queue and projects**.
- **Lessons and memory**.
- **Automations**.
- **Fleet and workers**.
- **Docs** — `docs/factory-loop.md`, `docs/software-factory.md`,
  `docs/orchestration.md`.

## G: Full game development pipeline

Owner's source. Session `game-toolchain` = `1281e6f2`; doc
`docs/game-toolchain.md` planned. The Roblox pipeline is Source G2, below.
Eleven groups in part 1, all covered below, plus the part-2 addendum.

### G.1 Engines and runtimes

- **Unreal Engine** — Blueprints and C++, UHT/UBT, Gameplay Ability System,
  UMG/Slate, Nanite/Lumen, packaging.
- **Unity** — C#, built-in/URP/HDRP, DOTS/ECS, Addressables, UI Toolkit,
  platform modules.
- **Godot** — GDScript, C#, GDExtension, renderers, export templates.
- **GameMaker** — GML, exports, extensions.
- **Defold** — Lua, collections, native extensions.
- **Cocos** — Cocos2d-x and Cocos Creator.
- **Roblox** — Luau, Studio, Rojo, DataStore, Marketplace, publishing;
  pipeline details in G2.
- **Custom engines** — C/C++/Rust cores, scripting layers, in-house tools.

### G.2 Rendering and graphics

- **APIs**: DirectX 12 (and 11 where needed), Vulkan, Metal, WebGPU, wgpu.
- **Shaders**: HLSL, GLSL, MSL, WGSL; DXC/FXC, glslang, SPIRV-Cross, naga.
- **Shaders, part 2**: Slang as the authoring language, Naga for WGSL
  validation and translation, RenderDoc for shader debugging and captures.
- Render graph, PBR, lighting, shadows, post-processing, upscalers,
  ray tracing.
- Platform quirks, validation layers, GPU capture workflows.

### G.3 DCC and asset formats

- **DCC**: Blender, Maya, ZBrush, Substance Painter/Designer, Houdini.
- **Interchange**: FBX, glTF/GLB, USD; KTX2/DDS textures, LODs, atlases.
- Import/export automation, round-trip validation, binary asset versioning.
- **Mocap and animation, part 2**: BlendCap, DeepMotion, Rokoko, and
  retargeting onto the engine's skeleton.

### G.4 Middleware and services

- **Physics**: Jolt, Havok.
- **Navigation**: Recast/Detour.
- **Audio**: Wwise, FMOD.
- **Services**: Epic Online Services, Steamworks, PlayFab, Photon, Nakama.
- **AI**: behavior trees and GOAP (BT-GOAP).
- SDK wrappers per engine, entitlements, offline mocks.
- **Audio production, part 2**: DAWs, Wwise/FMOD authoring, SFX libraries.

### G.5 Optimization budgets

- CPU/GPU frame budgets in milliseconds, draw calls, triangles, overdraw,
  memory arenas, streaming, pools, LOD/culling/occlusion.
- Texture and shader budgets, loading times, battery and thermals.
- Budget templates per platform, automated checks in CI, capture baselines.

### G.6 Platform specifics

- Windows, macOS, Linux/SteamOS, **Steam Deck** (Proton, Deck Verified).
- **Consoles**: PlayStation, Xbox, Nintendo Switch.
- Mobile (iOS, Android) and web (WASM/WebGPU).
- Devkits, certification (TRC/XR/TCR), storefront rules, input stacks,
  achievements, cloud saves.
- **Anti-cheat, part 2**: Easy Anti-Cheat (EAC), BattlEye, server-side
  validation.
- **Accessibility, part 2**: platform accessibility guidelines, remapping,
  subtitles and captions, colorblind modes, screen readers, difficulty
  options.
- **UI/HUD rules, part 2**: safe areas, HUD scaling, controller navigation,
  localized layout expansion.
- **Ratings compliance, part 2**: PEGI, ESRB and CERO questionnaires and
  content descriptors.

### G.7 CI tiers

- **Entry**: GitHub Actions.
- **Scale**: TeamCity, Jenkins.
- **AAA**: Horde, Incredibuild.
- Build graphs, shared caches (DDC/UBA), artifact storage, console target
  builds, signing and notarization, per-platform agents.

### G.8 Version control

- **Git with LFS** versus **Perforce Helix Core**.
- Branching models, file locking, workspace mapping, binary-artifact
  workflows.

### G.9 Testing and profiling

- Unit, integration, automation, headless smoke, gameplay automation, soak
  and performance tests, multiplayer tests.
- **Profiling**: RenderDoc, PIX, Perfetto; frame captures as CI artifacts.
- Crash reporting, telemetry, playtests.
- **Per-frame telemetry, part 2**: frame timings, hitch detection, event
  traces shipped from builds and read in Perfetto.

### G.10 AI boundaries

- Agents may: code, tools, docs, tests, pipeline glue, content iteration,
  review support.
- Human or legal sign-off: generated assets, IP and licensing,
  accreditations, console compliance, shipping decisions.
- Guardrails: asset provenance, no unlicensed assets, review gates.

### G.11 Distribution and monetization

- **Storefronts**: Steam, Epic, itch.io, GOG, consoles, App Store, Play
  Store.
- **Models**: premium, free-to-play, IAP, battle pass, ads, DLC,
  subscriptions.
- Live ops, analytics, age ratings, localization, marketing, refunds, tax.
- **Modding and Steam Workshop, part 2**: official modding SDKs, Workshop
  upload and subscriptions.
- **Live ops, part 2**: events, seasons, remote config, economy monitoring.

### G part 2: owner addendum

Part 2 adds 10 areas to G, all mapped to the same session request,
`game-toolchain` = `1281e6f2`.

| Part-2 area | G group | Anchor / status |
| --- | --- | --- |
| Anti-cheat: EAC, BattlEye, server-side validation | G.6 | Vendor SDKs; unverified |
| Audio production: DAW, Wwise, FMOD, SFX libraries | G.4 | Vendor docs; unverified |
| Mocap/animation: BlendCap, DeepMotion, Rokoko, retargeting | G.3 | Vendor docs; unverified |
| Game accessibility | G.6 | Platform guidelines; unverified |
| UI/HUD rules | G.6 | Platform guidelines; unverified |
| PEGI/ESRB/CERO compliance | G.6 | Rating-authority docs; unverified |
| Modding and Steam Workshop | G.11 | `Facepunch/Facepunch.Steamworks`; verified |
| Live ops | G.11 | `heroiclabs/nakama`; verified |
| Per-frame telemetry | G.9 | `google/perfetto`; verified |
| Shaders: Slang, Naga, RenderDoc | G.2 | `baldurk/renderdoc` verified; Slang and Naga unverified |

Count: part 1 has 11 groups, part 2 has 10 areas, so G enumerates **21
areas**, all mapped to `1281e6f2`.

## G2: Roblox pipeline

Owner's source, separate from G. Session request `roblox-toolchain`;
doc `docs/roblox-toolchain.md` planned. Eleven groups, all enumerated.

### G2.1 Luau

- Luau language and type checker (`--!strict`, luau-analyze), libraries,
  `task` scheduler, performance idioms.
- Editor tooling: luau-lsp, StyLua, Selene.

### G2.2 Rojo

- Project files, sourcemap sync into Studio, build to place files,
  `rojo serve` and `rojo build`, package and model layout.
- Anchor: `rojo-rbx/rojo` (verified).

### G2.3 Studio MCP

- Driving Studio from an agent: data model inspection, part creation,
  script execution, tool boundaries and permissions.

### G2.4 Open Cloud API

- REST endpoints for places, universes, data stores, messaging, assets,
  users and groups; API keys and OAuth; rate limits and webhooks.

### G2.5 CI

- Headless builds, TestEZ-style unit tests, Luau outside Studio, GitHub
  Actions runners, artifact upload, Open Cloud deployment of places.
- Anchors: `actions/runner` (verified), `rojo-rbx/rojo` (verified).

### G2.6 Performance gates

- MicroProfiler, developer console, FPS/memory/instance/network stats,
  per-frame budgets, automated captures and thresholds.

### G2.7 2D and character

- 2D: ScreenGui, UDim2, layouts, sprite sheets, image labels.
- Character: Humanoid, R6/R15, HumanoidDescription, custom rigs, movement.

### G2.8 Animation

- Animation Editor, clips and keyframes, IKControl, animation events,
  upload and moderation, retargeting, third-party animators.

### G2.9 Monetization and DevEx

- Game passes, developer products, Marketplace, subscriptions, Premium
  payouts, Robux pricing, DevEx eligibility and rates, revenue share,
  analytics.

### G2.10 Plugins

- Studio plugins in Luau: `plugin` API, toolbar and dock widgets,
  publishing, permissions, plugin security boundaries.

### G2.11 Security

- Server authority, remote validation, client trust boundaries,
  anti-exploit, DataStore hygiene, secret handling for Open Cloud keys,
  moderation.

## G3: 3D modeling and texturing pipeline

Owner's source, mapped to the same session request as G:
`game-toolchain` = `1281e6f2`. Execution core: Blender headless `bpy`
scripts. Ten groups, all enumerated.

### G3.1 Fixed pipeline order

1. Concept
2. Blockout
3. Sculpt
4. Retopo
5. UV
6. Bake
7. PBR
8. Rig/LOD
9. Export
10. Import
11. Optimize

The order is fixed; each stage has an exit criterion before the next starts.

### G3.2 DCC tools

- Blender (the execution core), ZBrush, Maya, Houdini, Nomad.
- Interchange between them: goZ, FBX/OBJ/USD, Houdini HDAs.

### G3.3 Retopology

- Methods by asset type: manual poly modeling, quad draw, automatic
  (ZRemesher, Quad Remesher), decimate plus cleanup, boolean and kitbash
  cleanup.
- Asset types: characters, hard-surface, environment props, vegetation,
  modular kits.

### G3.4 UV rules

- Two-channel UVs: one set for textures, a second for lightmaps or decals.
- Rules: no overlaps except mirrored seams, consistent texel density,
  padding and gutters, UDIMs for large assets.

### G3.5 Baking map set

- Maps: normal (tangent and object), AO, curvature, position, thickness, ID,
  cavity.
- Bake from high to low poly: cage and ray distance, skew, one map set per
  material.

### G3.6 PBR map sets and engine packing

- Sets: base color, metallic, roughness, normal, AO, height, emissive,
  opacity.
- Packing per engine: Unreal ORM (occlusion, roughness, metallic); Unity
  mask map; Godot glTF metallic-roughness (G roughness, B metallic) with
  occlusion separate.

### G3.7 AI texturing (external)

- Meshy, Tripo, Rodin as external services, outside the execution core.
- Reference or text prompt to texture, then review and cleanup in the DCC;
  provenance and licensing recorded.

### G3.8 Compression and VRAM

- BC7 for desktop, ASTC for mobile, BC5 for normals, ETC2 fallback.
- Mip chains, VRAM budgets per platform, streaming, atlases and texture
  arrays.

### G3.9 LOD chains

- Decimate (collapse, planar, ratio), LOD groups and screen-size
  thresholds, impostors, Nanite for dense static meshes, HLOD.

### G3.10 Execution core: Blender headless bpy

- `blender --background --python`: operators versus the data API, `bmesh`,
  scene setup, Cycles baking, glTF/FBX export, validation, logging and exit
  codes.
- Deterministic runs, one script per stage, a driver that runs the fixed
  order and stops on the first failed exit code.

## G4: Nintendo platforms

Owner's source, a platform section of G mapped to `game-toolchain` =
`1281e6f2`. Eight groups. Boundaries: the official SDK is unavailable
(NDA). This plan enumerates no custom-firmware installation, no exploit
execution, no backup loading and no use of leaked SDKs; only open homebrew
toolchains for legal homebrew development are listed.

### G4.1 Official Switch 2 and Switch 1

- Nintendo SDKs under NDA; Lotcheck certification for releases.
- Unavailable by design: no leaked SDKs, no NDA material.

### G4.2 Switch 2 homebrew

- kaiHEN, libounce, OunceVK (Vulkan), ounce-devkit.
- Unverified anchors; check each project's licence and docs before use.

### G4.3 Switch 1 homebrew

- Atmosphere (homebrew environment), libnx, devkitA64.
- libnx: service API, graphics (EGL/OpenGL, deko3d), input.

### G4.4 Wii

- libogc, devkitPPC, wiiload.
- GX graphics; Dolphin for development.

### G4.5 Wii U

- wut, powerpc-eabi-cmake, Aroma (homebrew environment), GX2.
- Cemu for development.

### G4.6 Boundaries

- No custom-firmware installation, no exploit execution, no backup
  loading, no leaked SDK.
- Homebrew only, own assets only, console terms respected.

### G4.7 Build and test

- devkitPro packages, Make and CMake, emulators (Dolphin, Cemu), hardware
  through homebrew loaders.
- CI: cross-compilers in containers; runtime tests on hardware are manual.

### G4.8 Rendering

- GX2 (Wii U), OunceVK (Switch 2), libnx GL and deko3d (Switch 1), GX
  (Wii).

## G5: Xbox platforms and cross-toolchain testing

Owner's source, a platform section of G mapped to `game-toolchain` =
`1281e6f2`. Eleven groups: ten Xbox groups and the unified testing pipeline
that spans every platform. Boundaries: the public GDK is documented;
GDKX material is NDA and is not reproduced here.

### G5.1 Hardware tiers

- Xbox One family through Series X|S; GDK targets and compatibility modes.
- Per-tier feature differences.

### G5.2 Public GDK vs NDA GDKX

- Public GDK: documented APIs and samples.
- GDKX: under NDA, unavailable here; no leaked material.

### G5.3 Dev Mode and Device Portal

- Dev Mode consoles, Device Portal, UWP sideloading for development.

### G5.4 ID@Xbox retail-as-devkit

- Claiming a retail console as a devkit through ID@Xbox, with programme
  membership.

### G5.5 Shader compiler

- ACO and xdxc; HLSL to Xbox targets; shader validation.

### G5.6 DirectStorage and compression

- DirectStorage 1.4, Zstd, GACL; GPU decompression and asset streaming.

### G5.7 Platform APIs

- GameInput, XAudio2, GameCore, XLive.

### G5.8 Per-console budgets

- CPU, GPU and memory bandwidth budgets per console tier.

### G5.9 Certification

- XR v16.7 and the Submission Validator.

### G5.10 Publishing

- Partner Center: packages, submission, flighting.

### G5.11 Unified 5-tier testing pipeline (all platforms)

1. **Fast feedback** — unit and contract tests on every change.
2. **Integration** — services and runner together.
3. **End-to-end** — the real app flow.
4. **Device-nightly** — real hardware and slow suites on a schedule.
5. **Release gate** — the full matrix before a release.

Each tier applies across E and G–G5, with its scope, runtime target, pass
criteria and platform coverage recorded.

## G6: PlayStation platforms

Owner's source, a platform section of G mapped to `game-toolchain` =
`1281e6f2`. Ten groups. Boundaries: TRC material is NDA, so only public
categories are listed; no jailbreak, payload deployment or leaked SDK is
documented.

### G6.1 Hardware tiers

- PS4, PS4 Slim, PS4 Pro; PS5, PS5 Slim, PS5 Pro.
- Per-tier features and compatibility.

### G6.2 Official SDK

- Orbis SDK under NDA; public headers only where Sony publishes them.
- No leaked SDK.

### G6.3 Dev and test kits

- Loaner dev/test kits; a retail console is not a devkit.

### G6.4 Graphics

- Vulkan GLSL to SPIR-V shader pipeline.
- PSSR upscaling and enhanced ray tracing on PS5 Pro.

### G6.5 Platform features

- DualSense, Tempest 3D audio, Activities.

### G6.6 Per-tier budgets

- CPU, GPU and memory budgets per hardware tier.

### G6.7 Certification and publishing

- TRC certification (public categories only) and Partner publishing.

### G6.8 PS4 homebrew

- Named environments: PS4SDK, GoldHEN.
- Boundary: no jailbreak or payload deployment.

### G6.9 PS5 homebrew

- Named environments: ps5-payload-sdk, Specter.
- Boundary: no jailbreak or payload deployment.

### G6.10 Boundaries

- TRC NDA, no jailbreak or payload deployment, no leaked SDK; own assets
  and legal homebrew only.

## H: Everything else (embedded and niche)

Owner's source. Session request `embedded-niche-toolchain`; doc
`docs/embedded-niche-toolchain.md` planned. Eight groups. Boundaries: no
flashing, no pairing, no network discovery and no device-facing automation.

### H.1 Smart TVs

- Platforms: Tizen, webOS, Roku, Android TV, Fire OS + Vega, Apple TV,
  Vizio, V, Titan, TiVo.
- DRM and focus management: remote navigation, media playback, store rules.

### H.2 Routers

- OpenWrt 25.12, LuCI, UCI, SQM, WireGuard, uqmi.

### H.3 Raspberry Pi 5

- Board stack: OS image, GPIO, camera, PCIe, cooling, headless setup.

### H.4 Cameras

- ONVIF Profiles S/T/G/M/V/Q/A/C; RTSP and HTTPS streams; H.265.

### H.5 IoT

- Matter 1.5/1.6, Thread 1.4, Zigbee 4.0, Z-Wave LR, Home Assistant,
  Mosquitto.

### H.6 Niche

- 3D printing slicers and Klipper.
- PX4, ArduPilot, MAVLink.
- SDR.
- E-ink.
- ROS 2.
- ESP32 and Zephyr embedded.
- Home-lab self-hosting.

### H.7 Boundaries

- No flashing, pairing, network discovery or device-facing automation.
- Documentation and code generation only; the owner performs device
  actions.

### H.8 Testing

- Emulators and simulators, static analysis, protocol schema validation,
  golden files; no live device automation.

## I: Minecraft server pipeline

Owner's source. Session request `minecraft-toolchain`; doc
`docs/minecraft-toolchain.md` planned. Ten groups. The brief's version
numbers are recorded as claims to verify in that workstream.

### I.1 Server stack

- Purpur, Paper, Folia and Velocity.
- Roles: Paper/Purpur as the server, Folia for regionized threading,
  Velocity as the proxy.

### I.2 Plugin baseline

Fixed seven plugins, in load order:

1. LuckPerms (permissions)
2. Vault (economy and permissions bridge)
3. ViaVersion (protocol compatibility)
4. Geyser (Bedrock clients)
5. Floodgate (Bedrock authentication)
6. WorldGuard (protection)
7. WorldEdit (editing)

### I.3 Custom systems

- Anti-cheat on NMS and Netty.
- Protection and rollback.
- Vault economy.
- Chat.
- Moderation.
- GUIs.
- Player data.

### I.4 Build

- Gradle, Java 25.
- `compileOnly` against the server API.
- paperweight for the Paper toolchain.
- shadow for fat jars; reproducible builds.

### I.5 JVM tuning

- G1GC flags, heap sizing, pause targets.

### I.6 Observability

- spark profiler, logs, timings.

### I.7 Deploy

- Docker/compose.
- GitHub Actions deploy.

### I.8 Resource packs

- `pack_format`, overlays, merging, hosting.

### I.9 Version verification

- Claims in the brief: server line 26.3, Java 25, ViaVersion 5.13.0,
  resource-pack `pack_format` 97–104.
- Status: unverified. Each is checked against upstream docs in the
  `minecraft-toolchain` workstream and is either verified or marked
  unverified.

### I.10 Boundaries and testing

- Own server only; no griefing or exploit tooling, no piracy or
  authentication bypass.
- Tests: plugin unit tests, server boot smoke, config validation,
  backup/restore drill.

## I2: Minecraft hosting and autonomous testing

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791`. Eight groups.

### I2.1 Hosting API

- Birdflop/Pterodactyl API with a `ptlc_` client token.
- The token is a secret: never logged or committed.

### I2.2 Test cycle

- backup → deploy → SSE-Done → Mineflayer suite → resources/spark →
  backup.
- At most 3 retries per cycle, then stop and report.

### I2.3 Mineflayer version cap

- Mineflayer's supported version cap is bridged by ViaVersion on the
  server side.

### I2.4 Anti-cheat false positives

- Critical test: a legitimate player action must not be flagged.

### I2.5 JVM tuning for container caps

- Owner correction: the server is **6 logical cores** (the brief assumed
  4). Plan rows use the 6-core parameterisation.
- `-XX:ActiveProcessorCount=6`; GC thread counts derived from 6.
- Still at most 2 backends on 12GB.
- Exact flags: I3.1.

### I2.6 Observability

- SSE `Done` as the completion signal, spark reports, resource usage.

### I2.7 Security boundaries

- Own server only; no destructive operations outside it; rate limits
  respected; tokens are secrets.

### I2.8 Parameterisation

- 6 cores, 12GB, 2 backends; every derived JVM flag recorded with its
  calculation.

## I3: Minecraft prison, PayNow and marketing

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791`. Eight groups.

### I3.1 JVM parameterisation (6-core)

- `-XX:ActiveProcessorCount=6`, `-XX:ParallelGCThreads=3`, no LargePages.
- Supersedes the brief's 4-core assumption (see I2.5).

### I3.2 PayNow

- PayNow plugin, paynow-gui, Velocity plugin.
- Store features: subscriptions, coupons, gift cards, gifting, hosted
  store, Management API.
- Product catalog template.

### I3.3 Prison systems

- PrisonCore, Pickaxe, Gangs, PvP, BlackMarket, LegalSystem, Events,
  Seasons.

### I3.4 Economy

- Three-currency economy: sinks, faucets and balances in the prison loop.

### I3.5 Testing

- Mineflayer prison tests.
- 15-bot performance test on 6 cores.

### I3.6 Marketing (docs-only external rows)

- Discord, server lists, content, season reset.
- Docs only: no posting or messaging from the agent.

### I3.7 Boundaries

- Payments go through PayNow; no card data, stay out of PCI scope; tokens
  are secrets.
- Own server only; no griefing or exploit tooling.

### I3.8 Verification

- PayNow API versions, plugin versions and the 15-bot target are
  unverified until checked in the workstream.

## I4: Romanica worked reference profile

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791` as a worked reference profile: the owner's real server.
Eight groups.

### I4.1 Repository stack

- RomanicaClient (Fabric mod).
- RomanicaLauncher (Helios).
- RomanicaPlugin.
- romanica-backend (Workers, PayNow webhook, Discord).
- romanica-frontend.
- romanica-resourcepack.

### I4.2 Progression

- cursus-honorum: 100 ranks, 10 prestige, 8 eras.

### I4.3 Systems

- Legions.
- Denarius.
- Era Aeternitatis faction story.

### I4.4 Store rule

- Cosmetics only.

### I4.5 Content gap

- 25 of 100 mines live; the remaining 75 are the gap.

### I4.6 Marketing and Discord

- Marketing and Discord operations, docs-only external rows.

### I4.7 Privacy

- Server IP and Discord invite are deliberately absent from plan docs;
  placeholders only (`<server-host>`, `<invite>`).

### I4.8 Verification

- Repository anchors are local to the owner's machine and unverified here;
  the live-mine count comes from the brief.

## I5: Romanica website, zero-budget and marketing

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791` as the operations appendix. Nine groups.

### I5.1 Website

- Sections: home, wiki, store, news, client, API.
- Gaps: `/help` and `/guide` currently 404.

### I5.2 Zero-dollar stack

- Free-tier stack table; only Birdflop and the domain cost money.

### I5.3 Break-even

- About 6 VIP sales per month at a 2.5% PayNow fee.

### I5.4 Wiki SEO engine

- The 15-page wiki as the SEO engine.

### I5.5 Funnel

- YouTube, TikTok, Reddit, server lists and voting, Discord.
- Discord bot commands and weekly events.

### I5.6 Affiliates

- Zero-dollar affiliate deals.

### I5.7 Development priorities

- P0 store-GUI fix → wiki → mines 26–100 configs → prestige → faction
  story → website store → email routing.

### I5.8 90-day plan

- Phased plan across the priorities above.

### I5.9 Verification

- Costs, fee, break-even and site sections are unverified until checked;
  privacy placeholders only.

## I6: Romanica operations

Owner's source, a sub-source of I mapped to `minecraft-toolchain` =
`de185791` as the operations appendix. Nine groups.

### I6.1 EULA audit

- Cosmetics and convenience versus power.
- The cape rule.

### I6.2 Retention

- D1/D7/D30 tracker plus weekly actions.

### I6.3 Onboarding

- First-30-minutes funnel.
- Tutorial quest, welcome kit, free first rankup.

### I6.4 Revenue dashboard and break-even

- PayNow revenue dashboard Worker pattern.
- About $26/month break-even model.

### I6.5 Competitive positioning

- Anti pay-to-win stance, EV math.

### I6.6 Reliability

- Scenarios: OOM, disk, network, restart.
- Resources polling with Discord alerts.

### I6.7 Content treadmill

- Publishing cadences.

### I6.8 Prison26 reference

- Prison26 as the open-source reference.

### I6.9 Today plan and roadmap

- The 5-hour today plan and the 90-day roadmap.

## Session map

| Session | Id | Branch | Scope |
| --- | --- | --- | --- |
| fork-master-plan | `d7f6d190` | `codeden/fork-master-plan-everything-mapped-d7f6` | this plan |
| web-toolchain | `665c515e` | `codeden/web-toolchain-integration-full-ui-665c` | E-web |
| linux-toolchain | `c6e7944d` | `codeden/linux-toolchain-integration-full-pipelin-c6e7` | E-linux |
| android-toolchain | `caf5858c` | `codeden/android-toolchain-integration-full-lifec-caf5` | E-android |
| xtool-toolchain | `eeee66aa` | `codeden/xtool-ios-toolchain-integration-windows-eeee` | E-xtool |
| game-toolchain | `1281e6f2` | `codeden/game-toolchain-integration-full-pipeline-1281` | G parts 1–2, G3–G6 |
| roblox-toolchain | `…-a4c3` | `codeden/roblox-toolchain-integration-full-pipeli-a4c3` | G2 |
| embedded-niche-toolchain | not given | not given | H |
| minecraft-toolchain | `de185791` | not given | I, I2, I3, I4, I5, I6 |

## Completeness counts

| Source | Groups | Groups covered | Brief | Note |
| --- | --- | --- | --- | --- |
| A | 11 (repo-derived) | 11 | pending | map is repo-derived, not checked against the owner's brief |
| B | 10 (repo-derived) | 10 | pending | same |
| C | 11 (repo-derived) | 11 | pending | same |
| D | 8 (repo-derived) | 8 | pending | same |
| E | 4 platforms | 4 | delivered | web/linux part-2 topics included |
| F | 9 (repo-derived) | 9 | pending | same |
| G | 11 groups (part 1) + 10 areas (part 2) = 21 | 21 | delivered | full enumeration in G.1–G.11 and the part-2 addendum; all mapped to `1281e6f2` |
| G2 | 11 (Roblox groups) | 11 | delivered | full enumeration in G2.1–G2.11; all mapped to `roblox-toolchain` `…-a4c3` |
| G3 | 10 (modeling/texturing groups) | 10 | delivered | full enumeration in G3.1–G3.10; mapped to `game-toolchain` `1281e6f2` |
| G4 | 8 (Nintendo groups) | 8 | delivered | full enumeration in G4.1–G4.8; mapped to `game-toolchain` `1281e6f2` |
| G5 | 10 Xbox groups + 5 testing tiers = 15 | 15 | delivered | full enumeration in G5.1–G5.11; mapped to `game-toolchain` `1281e6f2` |
| G6 | 10 (PlayStation groups) | 10 | delivered | full enumeration in G6.1–G6.10; mapped to `game-toolchain` `1281e6f2` |
| H | 8 (embedded/niche groups) | 8 | delivered | full enumeration in H.1–H.8; mapped to `embedded-niche-toolchain` |
| I | 10 (Minecraft groups) | 10 | delivered | full enumeration in I.1–I.10; mapped to `minecraft-toolchain`; version claims unverified |
| I2 | 8 (hosting/testing groups) | 8 | delivered | full enumeration in I2.1–I2.8; 6-core parameterisation per the owner correction |
| I3 | 8 (prison/PayNow/marketing groups) | 8 | delivered | full enumeration in I3.1–I3.8; exact JVM flags recorded |
| I4 | 8 (Romanica profile groups) | 8 | delivered | full enumeration in I4.1–I4.8; privacy placeholders only |
| I5 | 9 (website/budget/marketing groups) | 9 | delivered | full enumeration in I5.1–I5.9; costs unverified |
| I6 | 9 (operations groups) | 9 | delivered | full enumeration in I6.1–I6.9; metrics and legal readings unverified |

## Unverified register

| Row | Status | Reason | How to settle |
| --- | --- | --- | --- |
| A–D, F source briefs | pending | Not delivered in this session; their maps are repo-derived | Owner delivers each brief; re-letter if the owner's taxonomy differs |
| Proprietary middleware and tools (Havok, Wwise, FMOD, PIX, Perforce, Incredibuild, TeamCity, console SDKs) | unverified | No public repository anchor | Vendor documentation and SDK access |
| Game engine internal details | unverified | Engine repos are access-restricted or closed | Engine licences and devkits |
| G part-2 vendor tools (EAC, BattlEye, DAWs, BlendCap, DeepMotion, Rokoko, Slang/Naga, rating authorities) | unverified | Closed source or vendor-hosted; network checks blocked in this session | Vendor documentation and SDK access |
| Roblox session id | unverified | Only the branch suffix `a4c3` is known | Session list from CodeDen |
| G2 vendor anchors (Studio MCP, Open Cloud, MicroProfiler, DevEx, plugins) | unverified | Roblox docs are hosted at create.roblox.com, not GitHub; network checks were blocked in this session | Roblox documentation and Open Cloud keys |
| G3 vendor tools (ZBrush, Maya, Houdini, Nomad) and AI texturing (Meshy, Tripo, Rodin) | unverified | Closed source or external services; no public repository anchor | Vendor documentation and accounts |
| G4 Nintendo official SDK | unavailable | NDA; not used | Never; stay on open homebrew toolchains |
| G4 homebrew anchors (kaiHEN, libounce, OunceVK, ounce-devkit, Atmosphere, libnx, wut, Aroma, GX2, libogc) | unverified | Not resolved in this session (network checks blocked) | Resolve each project on GitHub and record licences |
| G5 GDKX and Xbox tooling | unavailable / unverified | GDKX is NDA; DirectStorage, xdxc and XR docs are vendor-hosted | Public GDK docs and Partner Center access |
| G6 Orbis SDK and TRC | unavailable | NDA; only public categories are listed | Partner programme access |
| G6 homebrew anchors (PS4SDK, GoldHEN, ps5-payload-sdk, Specter) | unverified | Not resolved in this session (network checks blocked) | Resolve each project on GitHub and record licences |
| H vendor and device anchors (TV platforms, OpenWrt, ONVIF, Matter, PX4, ROS 2, ESP32, Zephyr) | unverified | Vendor/device documentation, not repository paths; network checks blocked | Resolve each project's docs and record versions |
| H device automation | out of scope | Boundary: no flashing, pairing, discovery or device-facing automation | Owner performs device actions |
| I version claims (26.3, Java 25, ViaVersion 5.13.0, pack_format 97–104) | unverified | Brief values not yet checked against upstream | Verify in the `minecraft-toolchain` workstream or mark unverified |
| I plugin anchors (Purpur, Paper, Folia, Velocity, LuckPerms, Vault, ViaVersion, Geyser, Floodgate, WorldGuard, WorldEdit, spark) | unverified | Not resolved in this session (network checks blocked) | Resolve each project on GitHub and record versions |
| I2 capacity assumptions (12GB, 2 backends) | unverified | Brief parameters; the owner has corrected cores to 6 | Measure on the actual container and record the result |
| I3 PayNow API and plugin versions, 15-bot target | unverified | Not checked in this session | Verify against PayNow docs and a measured run |
| I3 marketing channels (Discord, server lists, content) | external | Outward-facing; docs-only rows | Owner runs any posting |
| I4 repository anchors | unverified | Local repos on the owner's machine | Map each repo when the session has access |
| I4 live-mine count (25/100) | unverified | From the brief only | Recount against the server |
| I4 server IP and invite | excluded | Privacy rule: never in plan docs | Keep placeholders only |
| I5 costs, PayNow fee and break-even | unverified | Brief figures, no invoice or fee sheet checked | Recompute from the actual bills and fee |
| I5 website sections and 404 gaps | unverified | Not checked against the live site | Walk the site and record each route |
| I6 EULA reading | unverified | Not legal advice; the owner decides | Check with Mojang/Microsoft terms and the owner |
| I6 retention, break-even and reliability figures | unverified | Brief figures, not measured | Instrument the server and recompute |
| I6 Prison26 anchor | unverified | Not resolved in this session | Confirm the repository and licence |

## GitHub enumeration

Resolved in one GraphQL query against GitHub (`gh api graphql`) as
`MylesThePro1`. `verified` means the repository resolved; `unverified` rows
are listed underneath with a reason.

| Source | Item | Anchor | Status |
| --- | --- | --- | --- |
| G.1 | Unity | `Unity-Technologies/UnityCsReference` | verified |
| G.1 | Godot | `godotengine/godot` | verified |
| G.1 | Defold | `defold/defold` | verified |
| G.1 | Cocos | `cocos/cocos-engine`, `cocos2d/cocos2d-x` | verified |
| G.1 | Roblox tooling | `rojo-rbx/rojo` | verified |
| G.1 | Custom engines, example | `bevyengine/bevy` | verified |
| G.2 | WebGPU spec | `gpuweb/gpuweb` | verified |
| G.2 | wgpu | `gfx-rs/wgpu` | verified |
| G.2 | Vulkan samples | `KhronosGroup/Vulkan-Samples` | verified |
| G.2 | DirectX samples | `microsoft/DirectX-Graphics-Samples` | verified |
| G.3 | Blender | `blender/blender` | verified |
| G.3 | glTF | `KhronosGroup/glTF` | verified |
| G.3 | USD | `PixarAnimationStudios/OpenUSD` | verified |
| G.3 | FBX and other import | `assimp/assimp` | verified |
| G.3 | KTX2 | `KhronosGroup/KTX-Software` | verified |
| G.4 | Jolt | `jrouwe/JoltPhysics` | verified |
| G.4 | Recast | `recastnavigation/recastnavigation` | verified |
| G.4 | Nakama | `heroiclabs/nakama` | verified |
| G.4 | Steamworks | `Facepunch/Facepunch.Steamworks`, `rlabrecque/Steamworks.NET` | verified |
| G.4 | Behavior trees | `BehaviorTree/BehaviorTree.CPP` | verified |
| G.7 | GitHub Actions runner | `actions/runner` | verified |
| G.7 | Jenkins | `jenkinsci/jenkins` | verified |
| G.8 | Git LFS | `git-lfs/git-lfs` | verified |
| G.9 | RenderDoc | `baldurk/renderdoc` | verified |
| G.9 | Perfetto | `google/perfetto` | verified |
| G.11 | itch.io uploader | `itchio/butler` | verified |
| E-web | Figma API | `figma/rest-api-spec` | verified |
| E-web | DTCG | `design-tokens/community-group` | verified |
| E-web | Style Dictionary | `style-dictionary/style-dictionary` | verified |
| E-linux | Kernel | `torvalds/linux` | verified |
| E-linux | eBPF | `libbpf/libbpf` | verified |
| E-linux | io_uring | `axboe/liburing` | verified |
| E-linux | seccomp | `seccomp/libseccomp` | verified |
| E-linux | TUI | `ratatui/ratatui` | verified |
| E-linux | Virtualization | `qemu/qemu` | verified |
| E-linux | i18n | `unicode-org/icu` | verified |
| E-android | Build | `gradle/gradle` | verified |
| E-android | Language | `JetBrains/kotlin` | verified |
| E-xtool | xtool | `xtool-org/xtool` | verified |
| E-xtool | Swift | `swiftlang/swift` | verified |

Unverified anchors:

- Unreal Engine: `EpicGames/UnrealEngine` is access-restricted (404 without
  Epic organisation membership).
- raylib: the project is `raysan5/raylib`, not `raylib/raylib`; not rechecked.
- Wayland: the project is hosted on freedesktop GitLab, not GitHub.
- Havok, Wwise, FMOD, PIX, Perforce, Incredibuild, TeamCity, PlayFab: closed
  source; vendor documentation and SDKs only.
- Console SDKs (PlayStation, Xbox, Switch): NDA.

## Changelog

- Authored the full A–G frame and folded in the Source G delta (games
  section) and the E part-2 entries.
- Added G part 2 (anti-cheat, audio production, mocap/animation,
  accessibility, UI/HUD, PEGI/ESRB/CERO, modding/Steam Workshop, live ops,
  per-frame telemetry, shaders) and mapped it to `game-toolchain` =
  `1281e6f2`; G now enumerates 21 areas.
- Added Source G2 (Roblox pipeline) as its own source alongside G and mapped
  it to `roblox-toolchain` `…-a4c3`.
- Added Source G3 (3D modeling and texturing pipeline) and mapped it to
  `game-toolchain` `1281e6f2`.
- Added Source G4 (Nintendo platforms) as a G platform section mapped to
  `game-toolchain` `1281e6f2`, with the NDA and no-CFW/no-backup/no-leaked-SDK
  boundaries.
- Added Source G5 (Xbox platforms) and the unified 5-tier testing pipeline,
  both mapped to `game-toolchain` `1281e6f2`.
- Added Source G6 (PlayStation platforms) with the TRC-NDA and
  no-jailbreak/no-payload/no-leaked-SDK boundaries, mapped to
  `game-toolchain` `1281e6f2`.
- Added Source H (everything else: embedded and niche) mapped to
  `embedded-niche-toolchain`, with the no-flashing/no-pairing/no-discovery
  boundary.
- Added Source I (Minecraft server pipeline) mapped to
  `minecraft-toolchain`, with the brief's version numbers recorded as
  unverified claims.
- Added Source I2 (Minecraft hosting and autonomous testing) and the
  owner's 6-core correction (was assumed 4).
- Added Source I3 (Minecraft prison, PayNow and marketing) with the exact
  6-core JVM flags.
- Added Source I4 (Romanica worked reference profile) with privacy
  placeholders only.
- Added Source I5 (Romanica website, zero-budget and marketing) as the
  operations appendix.
- Added Source I6 (Romanica operations) with the EULA, retention,
  onboarding, revenue, positioning, reliability and roadmap rows.

