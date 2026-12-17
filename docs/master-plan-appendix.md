# Master plan completeness appendix

This is a merge-ready delta for the master plan's completeness appendix. It adds
**Source G (full game development pipeline)** and the **part-2 entries under
Source E (platforms and toolchains)**. Sources A–F are unchanged and are not
restated here; the canonical A–F text stays in the master plan itself.

Session references use the CodeDen session id, whose first four characters are
the branch suffix (`665c515e` ↔ `…-665c`).

## Source index

| Source | Brief | Planned doc | Session(s) |
| --- | --- | --- | --- |
| A–F | Unchanged; already enumerated in the master plan | — | — |
| **G** | Full game development pipeline | `docs/game-toolchain.md` | `game-toolchain` = `1281` |
| G-roblox | Roblox engine and platform sub-brief | `docs/roblox-toolchain.md` | `roblox-toolchain` = branch `…-a4c3` |
| E-web | Web toolchain, part 1 | `docs/web-toolchain.md` | `web` = `665c515e` |
| E-web | **Web part 2**: Figma MCP, DTCG/Style Dictionary, animation, 3D, charts, forms, state, API | `docs/web-toolchain.md` (part 2) | `web` = `665c515e` |
| E-linux | Linux toolchain, part 1 | `docs/linux-toolchain.md` | `linux` = `c6e7944d` |
| E-linux | **Linux part 2**: GUI toolkits, eBPF, io_uring, Landlock/seccomp, TUI, Wayland, i18n, a11y, release engineering, virtualization | `docs/linux-toolchain.md` (part 2) | `linux` = `c6e7944d` |
| E-android | Android toolchain | `docs/android-toolchain.md` | `android` = `caf5858c` |
| E-xtool | iOS toolchain on Windows via xtool | `docs/xtool-toolchain.md` | `xtool` = `eeee66aa` |

## Source G: full game development pipeline

### G.1 Engines and runtimes

- **Unreal Engine**: Blueprints and C++, UHT/UBT build tooling, Gameplay
  Ability System, UMG/Slate, Nanite/Lumen, target platforms and packaging.
- **Unity**: C#, built-in/URP/HDRP render pipelines, DOTS/ECS,
  Addressables, UGUI/UI Toolkit, Shader Graph, platform modules.
- **Godot**: GDScript, C#, GDExtension, Forward+/Mobile/Compatibility
  renderers, export templates.
- **GameMaker**: GML, runtime exports, extensions.
- **Defold**: Lua, collections, native extensions.
- **Cocos**: Cocos2d-x and Cocos Creator (TypeScript/C++).
- **Roblox**: Luau, Studio, Rojo and file sync, DataStore, Marketplace
  services, experience publishing.
- **Custom and proprietary engines**: C/C++/Rust cores, scripting layers,
  in-house tools, engine licensing.
- Engine choice and interop: engine-agnostic asset and source conventions,
  plugin boundaries, shared middleware.

### G.2 Rendering and graphics

- **APIs**: DirectX 12 (with DX11 where legacy titles need it), Vulkan,
  Metal, WebGPU, wgpu.
- **Shader languages and compilers**: HLSL, GLSL, MSL, WGSL; DXC/FXC,
  glslang, SPIRV-Cross, naga; shader variants and caching.
- Render graph, PBR, lighting (forward, deferred, clustered), shadows,
  post-processing, upscalers (DLSS/FSR/XeSS), ray tracing.
- Platform quirks: feature levels, driver bugs, validation layers, GPU
  capture workflows.

### G.3 DCC and asset pipeline

- **DCC tools**: Blender (Python/bpy, Geometry Nodes), Maya (MEL/Python),
  ZBrush, Substance Painter/Designer, Houdini (VEX, HDAs).
- **Interchange formats**: FBX, glTF/GLB, USD; texture formats (KTX2, DDS,
  block-compressed BCn/ASTC), LODs, atlases, compression.
- Import/export automation, round-trip validation, deterministic re-imports,
  binary asset versioning and diffing.

### G.4 Middleware and services

- **Physics**: Jolt, Havok.
- **Navigation**: Recast/Detour.
- **Audio**: Wwise, FMOD.
- **Platform and online services**: Epic Online Services (EOS),
  Steamworks, PlayFab, Photon, Nakama.
- **AI**: behavior trees and GOAP (BT-GOAP).
- Integration patterns: native SDK wrappers per engine, entitlements,
  offline mocks, credential handling.

### G.5 Gameplay and engine architecture

- ECS versus OOP, the game loop and fixed timestep, determinism, replay and
  save systems, modding and scripting layers.
- Networking: lockstep, rollback, client-server, matchmaking, latency and
  reconciliation.
- Data-driven design, level editors, authoring tools.

### G.6 Optimization and performance budgets

- CPU and GPU frame budgets in milliseconds, draw calls, triangles,
  overdraw, memory arenas, streaming, object pools, LOD/culling/occlusion.
- Texture and shader budgets, shader variant explosion, loading times,
  battery and thermals on handhelds.
- Budget templates per platform, automated budget checks in CI, capture
  comparison against baselines.

### G.7 Platforms and certification

- Windows, macOS, Linux/SteamOS, **Steam Deck** (Proton, Deck Verified),
  **consoles** (PlayStation, Xbox, Nintendo Switch), mobile (iOS, Android),
  web (WASM/WebGPU).
- Devkits, certification requirements (TRC/XR/TCR), storefront rules,
  controller and input stacks (Steam Input, XInput, SDL), achievements,
  cloud saves, entitlements.

### G.8 Build, CI and version control

- **Version control**: Git with LFS, Perforce Helix Core; branching models,
  file locking, workspace mapping, binary-artifact workflows.
- **CI tiers**: GitHub Actions (entry tier) → TeamCity/Jenkins (scale tier)
  → Horde/Incredibuild (AAA distributed build and acceleration tier).
- Build graphs, shared caches (DDC/UBA), artifact storage, console target
  builds, code signing and notarization, per-platform agents.

### G.9 Testing, QA and profiling

- Unit, integration and automation tests; headless runs; smoke tests;
  gameplay automation; soak and performance tests; multiplayer tests.
- **Profiling and capture**: RenderDoc, PIX, Perfetto (plus engine
  profilers and tracing tools); frame captures kept as CI artifacts.
- Crash reporting, telemetry, playtest feedback loops.

### G.10 AI boundaries

- What agents may do: code, tools, docs, tests, pipeline glue, content
  iteration and review support.
- What needs human or legal sign-off: generated assets, IP and licensing,
  accreditations, console compliance, shipping decisions.
- Guardrails: provenance for generated assets, no unlicensed assets,
  review gates before anything ships.

### G.11 Distribution and monetization

- **Storefronts**: Steam, Epic Games Store, itch.io, GOG, consoles,
  App Store, Play Store.
- **Models**: premium, free-to-play, IAP, battle pass, ads, DLC,
  subscriptions.
- Live ops, analytics, age ratings (ESRB/PEGI), localization, marketing
  beats, refunds and tax.

### G.12 Session mapping

- `docs/game-toolchain.md` ← `game-toolchain` session `1281`.
- `docs/roblox-toolchain.md` ← `roblox-toolchain` session (branch `…-a4c3`),
  treated as a G sub-brief because Roblox is listed among G's engines.

## Source E: part-2 entries

### E-web, part 2

Adds to the existing web toolchain brief:

- Figma MCP for design-to-code handoff.
- DTCG design tokens and Style Dictionary pipelines.
- Animation, 3D, charts, forms, state management and API layers.

Session: `web` = `665c515e`.

### E-linux, part 2

Adds to the existing Linux toolchain brief:

- GUI toolkits.
- eBPF and io_uring.
- Landlock and seccomp sandboxing.
- TUI frameworks.
- Wayland.
- i18n, accessibility, release engineering and virtualization.

Session: `linux` = `c6e7944d`.

### E-android and E-xtool

- Android toolchain: session `android` = `caf5858c`.
- iOS toolchain on Windows via xtool: session `xtool` = `eeee66aa`.

Both stay under E alongside web and Linux.

## Coverage matrix

Every item named in the owner's brief maps to a section above:

| Brief item | Section |
| --- | --- |
| Engines: Unreal, Unity, Godot, GameMaker, Defold, Cocos, Roblox, custom | G.1 |
| Rendering: DX12, Vulkan, Metal, WebGPU, wgpu | G.2 |
| DCC: Blender, Maya, ZBrush, Substance, Houdini | G.3 |
| Formats: FBX, GLB, USD | G.3 |
| Middleware: Jolt, Havok, Recast, Wwise, FMOD, EOS, Steamworks, PlayFab, Photon, Nakama, BT-GOAP | G.4 |
| Optimization budgets | G.6 |
| Platform specifics, consoles, Steam Deck | G.7 |
| CI tiers: GitHub Actions → TeamCity/Jenkins → Horde/Incredibuild | G.8 |
| Version control: Perforce vs Git LFS | G.8 |
| Testing/profiling: RenderDoc, PIX, Perfetto | G.9 |
| AI boundaries | G.10 |
| Distribution/monetization | G.11 |
| Session request `game-toolchain`, `docs/game-toolchain.md` | G.12 |
| E-web part 2: Figma MCP, DTCG/Style Dictionary, animation, 3D, charts, forms, state, API | E-web, part 2 |
| E-linux part 2: GUI toolkits, eBPF, io_uring, Landlock/seccomp, TUI, Wayland, i18n, a11y, release engineering, virtualization | E-linux, part 2 |
| E sessions: web `665c515e`, linux `c6e7944d`, android `caf5858c`, xtool `eeee66aa` | E entries |

## Completeness checklist

- [x] G covers engines, rendering, DCC and formats, middleware, budgets,
  platforms, CI tiers and version control, testing/profiling, AI boundaries,
  distribution/monetization.
- [x] G has a session request (`game-toolchain`, `1281`) and a planned doc
  (`docs/game-toolchain.md`).
- [x] Roblox is mapped both as a G engine and to its own sub-brief.
- [x] Web part-2 topics are listed under E with session `665c515e`.
- [x] Linux part-2 topics are listed under E with session `c6e7944d`.
- [x] Android (`caf5858c`) and xtool (`eeee66aa`) stay under E.
- [x] Every brief keyword appears in the coverage matrix.
- [ ] A–F restated: not done here on purpose; they remain in the master plan.
