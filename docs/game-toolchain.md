# Game development toolchain

What CodeDen can and cannot do for game projects, per engine, host and pipeline stage. It is a
guide for agents and owners, not legal advice: every licence and rating claim is the vendor's or
rating body's to change, and the ones that matter are linked to their source.

**The one rule this document exists to keep honest:** CodeDen never installs a game engine, a DCC
tool, an SDK or a console toolchain, and never manages a licence or an account. It detects what is
already on the machine, runs it headless when it is there, and says exactly what is missing when
it is not. Multi-gigabyte engine downloads, Unity/Unreal licence activation, Epic/Roblox/Steam
accounts and console devkits are all owner steps, done outside CodeDen.

Detection runs on **the home runner's machine** (the computer running the CodeDen server and its
local runner). A project folder the home runner cannot see is reported as an error, not guessed
at. See "Detection and execution in CodeDen" for the exact probes.

## Related toolchain matrices

The platform toolchains are documented by their own sessions and land separately. This document
refers to them by subject (not a link that would be broken until they merge):

| Matrix | Covers | Session |
|---|---|---|
| iOS/macOS toolchain | Xcode, xtool, signing, App Store submission | eeee66aa |
| Android toolchain (its doc, `android-toolchain.md`, is in this checkout) | SDK/NDK, Gradle, signing, Play Store submission | caf5858c |
| Web toolchain | Browsers, PWAs, web store packaging | 665c515e |
| Linux toolchain | Native packages, Steam Deck | c6e7944d |
| Roblox toolchain | Rojo, Roblox Studio, Open Cloud | a4c3f9e0 |

Mobile and console store distribution below cross-refers to those matrices rather than repeating
them. Already in this checkout: [Android](android-toolchain.md) and
[Minecraft](minecraft-toolchain.md).

## Status legend

| Status | Meaning |
|---|---|
| **Supported** | CodeDen detects it and can run it headless on this machine, with streamed output, when its tool is present. |
| **External** | The work happens in a tool or service CodeDen does not run (a commercial IDE, a store, a rating body); CodeDen gives guidance and templates only. |
| **Planned** | A documented next step that is not implemented. No claim is made that it works today. |
| **Unavailable** | It cannot run here, and the exact blocker is named: a missing tool, a licence CodeDen cannot manage, or an NDA/devkit CodeDen can never provide. |

## Stage × engine matrix

| Stage | Godot | Unity | Unreal | GameMaker | Defold | Cocos Creator | Roblox | Custom engine |
|---|---|---|---|---|---|---|---|---|
| **Project detection** | Supported: `project.godot` | Supported: `ProjectSettings/ProjectVersion.txt` or `ProjectSettings.asset` | Supported: `*.uproject` | Supported: `*.yyp` | Supported: `game.project` | Supported: `assets/` + `settings/` layout (best effort) | Supported: Rojo `*.project.json`, `*.rbxl`, `*.rbxlx` | Not auto-detected: any folder is a project; use command checks |
| **Editor/build tool on machine** | Supported: `godot`, `godot4`, `Godot` on PATH | Conditional: `Unity` on PATH or Unity Hub's default editor folder; licence must be activated | Conditional: `RunUAT`, `UnrealBuildTool`, `UnrealEditor-Cmd` on PATH or Epic's default install folder | Unavailable: IDE-only builds found; no GameMaker on PATH | Unavailable: no editor or `Bob.jar` on PATH | Unavailable: no Cocos Creator CLI on PATH | Unavailable: Studio is not a headless build tool | Whatever the owner puts on PATH |
| **Headless build/export** | Supported: `--headless --path . --import`, `--quit`, `-s <script>`, `--export-release|debug <preset> <output>` when export templates are installed | Supported only with a licensed install: `-batchmode -quit -nographics -executeMethod`; otherwise Unavailable (blocker: licence activation, which CodeDen never manages) | Supported only with a licensed engine: `RunUAT BuildCookRun`; otherwise Unavailable (blocker: engine install + Epic account) | External: build in the GameMaker IDE | External: build with the editor or `Bob.jar` (Java) | External: build in the Cocos Creator editor | External: build/publish in Studio or via Open Cloud with an account and API key | Supported as plain command checks (the owner's own build line) |
| **Scripting checks** | Supported: GDScript and C# load/parse via the engine (`--quit`); script tests via `-s` | Conditional: C# compile/test via batchmode `-runTests` | Conditional: C++ via UAT (compiles the project's targets) | External: GML compiles in the IDE | External: Lua checks in the editor | External: TypeScript in the editor | External | Supported: any compiler or test runner as a command check |
| **Shader validation** | Supported when a compiler is on PATH: `glslangValidator`, `spirv-cross`, `dxc`, `metal`, `slangc`, `naga` (Godot shaders use its own language: not validated by these) | Same (Unity HLSL → platform compilers are inside the editor) | Same (UE's shader compiler is inside UAT) | External | External | External | External | Same, when the project's compiler is on PATH |
| **DCC pipeline** | External for DCC work; Blender Supported headless (`blender --background --python`) | Same | Same | Same | Same | Same | External | Same |
| **Middleware** | Detection only: config presence in the project (physics, audio, networking, anti-cheat, UI, modding, live ops) | Same | Same | Same | Same | Same | Same | Same |
| **Headless tests** | Supported where the project has a headless test runner (`-s addons/gut/gut_cmdln.gd` or any script) | Conditional: `-runTests -testPlatform EditMode|PlayMode` with a licence | Conditional: Automation specs through UAT | External | External | External | External | Supported: the project's own test command |
| **Distribution** | Store-independent builds; uploads External (Steam/Epic/GOG/itch/mobile) | Same | Same | Same | Same | Same | Roblox marketplace, External | Same |
| **Console export** | Unavailable: console SDKs are NDA + devkit; CodeDen can never provide them | Unavailable | Unavailable | Unavailable | Unavailable | Unavailable | Not applicable | Unavailable |

"Conditional" is not a fifth status: it is **Supported** when the licensed install is detected,
and **Unavailable** with the named blocker when it is not.

## Engines

### Godot (MIT)

- **Detected by** `project.godot`. The editor is looked up as `godot`, `godot4` or `Godot` on PATH.
- **Capability** `godot-headless`. Verified against the Godot command-line reference
  (docs.godotengine.org, 4.8 documentation):
  - `--headless` = `--display-driver headless --audio-driver Dummy`, required on CI machines
    without a GPU.
  - `--path <dir>` points at a project; `--quit` loads it once and exits (a project/parse check).
  - `--import` starts the editor, imports resources, quits. Implies `--editor`.
  - `-s <script>` runs a `SceneTree`/`MainLoop` script (GUT and other headless test runners).
  - `--export-release <preset> <path>` / `--export-debug` need an **editor binary**, the preset
    from `export_presets.cfg`, **export templates installed**, and an existing target folder.
- **Version** Godot 4.8 is the current stable (godotengine.org, 10 December 2026); the brief
  named 4.7. Detection reads whatever `godot --version` reports and pins nothing.
- **Licence** MIT, no royalties: the engine is free, and a game made with it is the developer's.
- **Honest limits** Export templates are a separate ~1 GB download done in the editor; CodeDen
  detects the standard template folder and says in the report when it finds none. Console export
  needs Godot's console port under NDA, never CodeDen.

### Unity (commercial)

- **Detected by** `ProjectSettings/ProjectVersion.txt` (preferred) or
  `ProjectSettings/ProjectSettings.asset`. The editor is looked up as `Unity`/`unity` on PATH,
  then Unity Hub's default editor folder (read-only, bounded: newest version first). Unity 6
  LTS is the current LTS line; `ProjectVersion.txt` says what a project actually uses.
- **Capability** `unity-batchmode`, only when an editor is found. CodeDen does not probe its
  version: there is no safely headless way to ask, and launching it is not one.
- **Batchmode** (Unity's command-line arguments documentation): `-batchmode -quit -nographics
  -projectPath <dir> -executeMethod <method> -logFile -`, and `-runTests -testPlatform
  EditMode|PlayMode` for tests. A batchmode editor needs an **activated licence** from a
  signed-in Unity Hub; CodeDen cannot check, activate or manage it.
- **Pricing** (unity.com/products, checked 2026): Unity Personal is free for individuals and
  small businesses under **$200K** revenue and funding in the last 12 months; Unity Pro is
  required above that. The 2026 Pro list price is **$2,310/seat/year** (secondary sources agree;
  the exact price is the Unity store's to change). Unity Enterprise is quoted.
- **Never** CodeDen installs Unity Hub or an editor, signs anyone in, or handles a licence file.
  Without an editor the report says so and the check refuses with the reason.

### Unreal Engine (commercial)

- **Detected by** `*.uproject`. `RunUAT`, `UnrealBuildTool` or `UnrealEditor-Cmd` is looked up
  on PATH, then Epic Games Launcher's default engine folder (read-only, bounded: newest `UE_*`).
- **Capability** `unreal-uat`. Epic documents the packaging command as `RunUAT.bat BuildCookRun
  -project=MyProject.uproject -clientconfig=Development` (dev.epicgames.com, "Build Operations:
  Cook, Package, Deploy, and Run"). CodeDen adds `-noP4 -platform=<host> -build -cook -stage -pak
  -archive -archivedirectory=<output>` when a game check asks for it.
- **Pricing** (unrealengine.com/license, checked 2026): free for game developers, with a **5%
  royalty** on lifetime gross product revenue **above $1M**, per product; revenue from Epic
  Games Store sales is royalty-free. Non-game use is **$1,850/seat/year**. Unreal Engine 5.8 is
  the version named in the brief and in 2026 State of Unreal coverage (version detail:
  secondary source, unverified patch level).
- **Never** CodeDen installs Unreal (tens of GB), creates an Epic account, or activates a licence.
  Console targets need NDA'd platform extensions on top.

### GameMaker (commercial, external)

- **Detected by** `*.yyp`. No editor or CLI is shipped by CodeDen.
- **Licence** (gamemaker.io/get, checked 2026): free for non-commercial use with desktop exports;
  a one-off commercial licence (the FAQ lists **$99.99**) for commercial desktop/mobile use;
  console exports need a subscription and platform approval. Terms change: read the page.
- **Why unavailable** GameMaker builds in its IDE (its Igor CLI ships inside it), and CodeDen
  never installs or licenses it. Use an External entry: export in the IDE, then run the exported
  build as a command check.

### Defold (free, source-available)

- **Detected by** `game.project`. Editor and `Bob.jar` are not on PATH by default.
- **Licence** The Defold License (Apache-2.0-derived; it restricts commercialising the engine
  itself, not games made with it). Free to use and ship.
- **External** Build in the editor, or run `Bob.jar` with Java yourself. CodeDen downloads
  neither.

### Cocos Creator (external)

- **Detected, best effort,** by the `assets/` + `settings/` layout (there is no single marker).
- **External** Builds run in the Cocos Creator editor. Its engine source is open
  (Cocos2d-x is MIT); the editor is the vendor's. CodeDen installs neither.

### Roblox (proprietary platform, external)

- **Detected by** Rojo `*.project.json` / `default.project.json`, `*.rbxl` or `*.rbxlx`.
- **External** Building and publishing a place happens in Roblox Studio or through the Open
  Cloud APIs with a Roblox account and API key. **CodeDen never manages Roblox accounts, API
  keys or uploads.** Rojo only syncs files.
- **Monetization** Roblox's DevEx exchange rate is published at **$0.0038 per earned Robux**
  (minimum 30,000 Robux), per create.roblox.com (checked 2026). Platform fees and the exact
  revenue share are Roblox's to change.

### Custom engines

Any folder is a project, and any build line is a command check. There is no auto-detection: put
`"checks": ["./build.sh", "ctest --output-on-failure"]` (or the Windows equivalents) in
`.codeden/project.json`. The AI boundaries below still apply to netcode, save state and audio.

## Rendering APIs and shaders

| API | Where it runs | Shader source | What CodeDen can validate when the tool is present |
|---|---|---|---|
| Direct3D 12 | Windows, Xbox (NDA) | HLSL | `dxc` (detected, no version probe) |
| Vulkan | Windows, Linux, Android, Steam Deck | GLSL or HLSL → SPIR-V | `glslangValidator --version`, `spirv-cross --version` |
| Metal | macOS, iOS | MSL | `metal --version` (Xcode command-line tools) |
| WebGPU | Browsers | WGSL | `naga --version` |
| OpenGL / GLES | Desktop, mobile, web | GLSL | `glslangValidator` |
| wgpu (Rust) | Native and web via WebGPU | WGSL (and SPIR-V through Naga) | `naga` |

- **Guidance, not a promise**: a shader compile is a session command the agent runs with the
  project's compiler. When no compiler is on PATH the report says so and the agent must not
  claim a shader compiles.

| Compiler | A validation command (check `<tool> --help` for the installed version's flags) |
|---|---|
| `dxc` | `dxc -T ps_6_0 -E main shader.hlsl -Fo out.dxil` |
| `glslangValidator` | `glslangValidator -V shader.vert -o vert.spv` |
| `spirv-cross` | `spirv-cross vert.spv --output vert.metal` (or `--wgsl`) |
| `metal` | `xcrun -sdk macosx metal -c shader.metal -o shader.air` |
| `slangc` | `slangc shader.slang -target spirv -o shader.spv` |
| `naga` | `naga shader.wgsl shader.spv` |
- **Slang** is a cross-platform shading language with backends for HLSL, GLSL, SPIR-V, Metal and
  WGSL; `slangc` is detected when installed. **Naga** is the wgpu WGSL front end.
- **RenderDoc** (`renderdoccmd`/`qrenderdoc`), **PIX**, **Perfetto** and **Tracy** are detected
  presence-only: their GUI is never launched by CodeDen, which is why there is no version probe.
- **Godot shaders** use Godot's own shading language: the external compilers above do not
  validate them. Engine-side parse errors appear when the project loads (`--quit`).

## DCC pipeline

| Tool | Status | What CodeDen does |
|---|---|---|
| Blender | Supported, external tool | Detects `blender` on PATH and runs its version probe. Documents `blender --background --python <script>` as the one genuinely automatable DCC leg: an agent writes a bpy script, runs it as a session command, and checks the exported file. Blender is GPL: run it as a separate process, never link it into CodeDen. |
| REAPER | Detected only | Detects `reaper`/`REAPER`; no version probe. `reaper -renderproject <file.rpp>` renders a saved project's render settings **headlessly-ish**: this is community-verified (REAPER forum/blog posts), not an official CLI reference, and REAPER is a GUI app - use a timeout and, on Linux, an X display. |
| Maya, 3ds Max, ZBrush, Substance 3D, Houdini | External, manual | Commercial tools with their own scripting (MEL, Python, ZScript, VEX) and licences. CodeDen never installs or licenses them; the owner runs them. |
| Pro Tools, Logic Pro, Nuendo, Ableton Live | External, manual | Commercial DAWs. CodeDen detects none of them; DAW work is the owner's. |

**Interchange**: prefer glTF 2.0 (`.glb`) for game runtime assets, FBX where the engine's import
pipeline expects it, and USD/USDZ for scene and film-style pipelines. Blender's headless export
covers `glb`, `fbx` and `usd` (`bpy.ops.export_scene.*`), so an agent can convert between them
when Blender is present. Check the engine's importer for scale, axes and material limits - the
format is the easy part.

## 3D modeling and texturing pipeline

The asset pipeline in its fixed order. The only automatable leg is Blender headless; everything
else is a tool you run, documented so an agent can prepare and validate its inputs and outputs.

| # | Stage | Typical tools | CodeDen |
|---|---|---|---|
| 1 | Concept lock | Krita, Procreate, Photoshop, Nomad Sculpt (2D/3D concept) | External/manual. Agents may write a concept brief and critique references. |
| 2 | Blockout | Blender, Maya, 3ds Max, ZBrush | Blender supported headless for export/import checks; others external. |
| 3 | High-poly sculpt/model | ZBrush, Blender sculpt, Nomad | ZBrush and Nomad external (commercial). Blender headless can run a script but sculpting is interactive. |
| 4 | Low-poly retopo | ZBrush Retopo Brush, Maya Quad Draw, RetopoFlow, Quad Remesher, TopoGun, NKZ Retopia, RizomUV | External/manual (Blender's QuadriFlow can run headless, below). |
| 5 | UV, at least 2 channels | RizomUV, Blender, Maya | Blender headless: Smart UV Project and texel-density checks (below). UV0 textures, UV1 lightmaps. |
| 6 | Bake | Substance Designer/Painter, Marmoset, Blender Cycles, xNormal | Blender headless Cycles bake (normal/AO/curvature/cavity/position) is scriptable; the rest external. |
| 7 | PBR texturing | Substance Painter/Designer, ArmorPaint, Marmoset | External (ArmorPaint is the free alternative). Agents may generate material graphs/specs as text. |
| 8 | Rig and LOD chain | Maya HumanIK, Blender Rigify, engine retargeting | Blender headless can decimate LODs and export rigs; rigging itself is manual. |
| 9 | Export | Blender, Maya, ZBrush | Blender headless: FBX (rigged), GLB (unrigged), USD. Others external. |
| 10 | Engine import and validation | Godot/Unity/Unreal importers | Engine-supported import through checks where the engine exists; the importer logs are the validation. |
| 11 | Optimization pass | Engine import settings, texture compressors | Guidance and gates (texture compression, LOD, memory), applied as project settings by a human or an agent in project code. |

### Blender headless, the execution core

`blender --background --python <script> [-- <args>]` runs a bpy script with no UI. In CodeDen it
is a `game` check (`engine: "blender"`), so it is an argv, never a shell, with streamed output,
the check timeout, and the whole Blender tree killed on cancel:

```json
{ "checks": [
  { "game": { "engine": "blender", "action": "python", "script": "lod.py", "args": ["--ratios", "0.5,0.25,0.1"] }, "timeoutSec": 1800 }
] }
```

The scripts an agent writes (each is project code, reviewed like any other):

| Script | bpy outline | Notes |
|---|---|---|
| Remesh | `bpy.ops.object.voxel_remesh()` or `bpy.ops.object.quadriflow_remesh(target_faces=...)` | Deterministic with a fixed seed; high-poly input can take minutes. |
| LOD chain | Duplicate, then `bpy.ops.object.modifier_add(type='DECIMATE')` with `ratio` 0.5/0.25/0.1, apply, name `_LOD0..3` | Decimate for LODs, never retopo them. |
| UV | `bpy.ops.uv.smart_project(angle_limit=..., island_margin=...)`, then `bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)` | At least UV0 (textures) and UV1 (lightmap) on static meshes; check texel density (px/m) before baking. |
| Bake | Cycles, `bake_type` NORMAL/AO/etc., selected-to-active with an image node per map, resolution by target platform | Normal, AO, curvature, cavity, position; 2048 for heroes, lower for props. |
| Export | `bpy.ops.export_scene.fbx(...)` (rigged: `use_armature_deform_only`, `add_leaf_bones=False`) or `bpy.ops.export_scene.gltf(export_format='GLB')` / USD | Engine-correct axes and scale; verify by importing the result in the engine. |

Live smoke of a bpy script runs only when Blender is already on the machine; CodeDen never
installs it. The fake-binary tests assert the argv (`--background --python <script>`), not a real
render.

### PBR map packing (verify on import)

| Engine | Base colour | Normal | Roughness/Metal/AO | Height/Opacity |
|---|---|---|---|---|
| Unreal | sRGB, no AO | DirectX-style (green = -Y) normal, import as Normal | ORM packed (Occlusion=R, Roughness=G, Metallic=B) | Separate |
| Unity (URP/HDRP) | sRGB | OpenGL-style (green = +Y) normal, flip if needed | Mask map: R=Metallic, G=AO, B=Detail, A=Smoothness | Separate |
| Godot / glTF | sRGB baseColor | glTF normal (OpenGL-style) | metallicRoughness (B=metallic, G=roughness), occlusion separate | Separate |

This is a checklist to verify in the engine's importer, not a guarantee: each importer has its
own channel quirks.

### Texture compression, memory and LOD gates

| Target | Compression | Budget |
|---|---|---|
| PC / current consoles | BC7 (colour), BC5 (normals), BC4 (single channel) | Hero character 2048² ≤ ~500 MB total scene textures; props 1024²; small VFX 512². |
| Mid mobile / handheld | ASTC 6×6 | Halve the desktop budgets; mips and atlases first. |
| Low mobile | ASTC 8×8 | Quarter; prefer vertex colour/unlit. |

- VRAM budgets are project targets, not engine limits: set them in the project's import rules
  and check them with a capture (RenderDoc/PIX) or engine stats, never by assumption.
- Atlas small materials, keep mipmaps (they save bandwidth and fix aliasing), and never ship an
  uncompressed 4K texture by accident; a CI import check can fail a build over the budget.
- LODs come from decimating the high-poly/low-poly source, with screen-size thresholds and
  hysteresis. UE's Nanite is Unreal-only: elsewhere use LODs and impostors.

### External/manual DCC entries

| Tool | Note |
|---|---|
| ZBrush | Commercial (Maxon); Retopo Brush and the Substance Bridge are interactive. |
| Maya | Commercial (Autodesk); Quad Draw and HumanIK are interactive. |
| 3ds Max / Datasmith | Commercial; Datasmith imports/interchanges scenes through Unreal's pipeline. |
| Houdini | Commercial (SideFX); procedural/APEX rigs run in Houdini, exported via FBX/USD. |
| Substance Painter/Designer/Sampler | Commercial (Adobe subscription). The 12.2 cage painting, continuous rebake and OpenPBR features are the vendor's release notes: **unverified here**, check the current Adobe docs. |
| Marmoset Toolbag | Commercial; bake viewer and presentation. |
| ArmorPaint | Free/open alternative for hand-painted PBR textures. |
| RizomUV | Commercial (free trial); UV packing. |
| RetopoFlow, Quad Remesher, TopoGun, NKZ Retopia | Retopo tools with their own licences; Quad Remesher is also a Blender add-on. |
| Nomad Sculpt, Krita, Procreate | Concept tools (Nomad/Krita/Procreate commercial or free tiers); external. |

### AI generation and texturing services

Meshy (7.5/N1), Tripo3D, Rodin (Gen-2.5) and Triverse generate meshes/textures as **external
services with accounts and API keys**. CodeDen never creates an account, uploads a mesh or
automates their sites; the owner does that, and their terms decide what you may ship. The
documented policy is hero-vs-prop: AI-generated assets are a starting point for props and
background pieces, refined by a human in Substance/Blender before shipping; hero characters and
anything hand-animated start from human modeling. Check each service's licence for commercial
use and ownership of generated output before shipping.

## Middleware

Presence in the project's files only. CodeDen bundles no SDK, calls no service, stores no
credentials, and runs no anti-cheat. Each entry below is what detection recognizes and what the
agent may safely do.

| Layer | Detected by (examples) | CodeDen's guidance |
|---|---|---|
| Physics | Jolt (`JoltPhysics/`, `jolt`), Havok, PhysX | Build the project's own dependency. Jolt is MIT, PhysX BSD-3-Clause; Havok is commercial (free inside Unreal). Never vendor a licence file you don't have. |
| Navigation | Recast & Detour (`RecastNavigation/`, `Recast/` + `Detour/`) | zlib. Navmesh generation is the project's pipeline; agents may edit navmesh params, not rewrite the library. |
| Audio | Wwise (`.wwu`, `.wproj`, `Wwise/`), FMOD (`.fspro`, `fmodstudio/`, `fmod/`) | Commercial middleware with free indie tiers. Soundbank/event builds happen in Wwise Authoring or FMOD Studio (external). Agents may write the integration code and event-name constants, never call the authoring tool. See Audio production. |
| Networking | Steamworks (`steam_appid.txt`, `steam_api64.dll`, `libsteam_api`), EOS (`EOSSDK`, `OnlineSubsystemEOS`), Photon | Credentials and dashboards are the owner's. Agents write client code against the project's existing SDK; they never create accounts, keys or app ids. |
| Backend / live ops | PlayFab, Firebase (`firebase.json`, `google-services.json`), Unity Gaming Services, Nakama | App-backend guidance; deploying or spending money is the owner's step. Sentry/Crashlytics config is detected and treated as live-ops. |
| Anti-cheat | Easy Anti-Cheat, BattlEye, Denuvo, Vanguard, ShieldGuard folders/config | Presence only. See Anti-cheat. |
| UI | Unity UI Toolkit (`.uxml`, `.uss`) | See UI/HUD. |
| Modding | Steam Workshop (`workshop/`, `*.workshop.json`) | Uploads need the owner's Steam credentials and SteamPipe config: a manual release step. |

Behaviour trees and GOAP are code patterns, not identifiable SDKs: there is nothing to detect,
and agents write them as ordinary project code.

## Anti-cheat

High risk in multiplayer, and a place where CodeDen's boundary is deliberately narrow.

| Product | Typical integration | CodeDen |
|---|---|---|
| Easy Anti-Cheat (EAC) | Free through Epic Online Services; SDK integrated by the game owner | Presence detection (EOS/EAC folders). Never bundled, configured or bypassed. |
| BattlEye | Licensed by the game owner | Presence only. |
| Riot Vanguard | Kernel-level Windows service | Presence only. Never installed or bundled. |
| Javelin | Commercial | Presence only. |
| ShieldGuard | Commercial | Presence only. |
| Denuvo | Commercial, under NDA | Presence only. |
| Custom server-side checks | The game's own code | **Supported**: agents write validation code as normal project code. |

- **The security boundary you control is the server.** Client anti-cheat raises the cost of
  cheating; it is not a substitute for server-authoritative validation. Write hit registration,
  movement/speed caps, cooldowns, inventory and currency changes as checks the server performs
  on data it can verify, and treat every client message as untrusted. This is a security
  principle from the brief, not a vendor guarantee - no anti-cheat vendor promises a cheat-free
  client.
- **EAC on Linux (verified)**: Epic's own announcement (onlineservices.epicgames.com, 14 Oct
  2026, updated 2 Dec 2026) says EAC Linux v2 does **not** install or load an anti-cheat kernel
  module. It uses a systemd service plus eBPF programs attached to the kernel's BPF LSM hooks,
  and requires Secure Boot with a well-known key, TPM 2.0, measured boot, IOMMU, kernel
  lockdown integrity mode, kexec disabled and the BPF LSM active. Epic's FAQ also says Steam
  Deck and Steam Machine do not currently support the Secure Boot features it relies on. The
  eBPF side is source-available under GPL-2.0 (EpicGames/eac-ebpf).
- CodeDen never bundles kernel drivers or services, and never integrates a licensed anti-cheat
  SDK beyond noticing it is there.

## Audio production

| Tool | Status | Notes |
|---|---|---|
| REAPER | Detected only | Cross-platform commercial DAW with an unlimited evaluation; detected on PATH. Headless render via `-renderproject` is community-verified (see DCC pipeline), not an official CLI guarantee. |
| Wwise / FMOD | Detection + guidance | Project middleware; event and bank builds are external authoring-tool steps (see Middleware). |
| Pro Tools, Logic, Nuendo, Ableton Live | External | Commercial DAWs, owner-run. |
| SFX libraries | External | Freesound mixes CC0, CC-BY, CC-BY-NC and others - check each sound's licence page before shipping. BBC Sound Effects are licensed for personal/educational use; commercial use needs BBC's licence. Assets are the owner's to license, and CodeDen ships none. |

**Event-structure generation from a JSON spec** is a safe, useful pattern: the owner writes a
spec, the agent writes the JSON and the engine-side constants, and a human reviews it. CodeDen
bundles no audio middleware, so nothing here calls Wwise or FMOD.

```json
// audio-events.json (a project file, not a CodeDen format)
{ "events": [
  { "name": "Player/Footstep/Grass", "bus": "SFX", "maxInstances": 4 },
  { "name": "UI/Click", "bus": "UI", "maxInstances": 1 }
] }
```

The agent can generate `<AudioEvents>.cs`/`.gd` constants and the authoring-tool import list from
this. Creating the actual Wwise/FMOD events, soundbanks and mixes stays with a human in the
authoring tool. Timing-sensitive audio (beat sync, lipsync, dialogue ducks) **always** needs human
review: generated numbers are a starting point, not a mix.

## Mocap and animation

| Source | Status | Notes |
|---|---|---|
| Optical / inertial mocap hardware | External | Hardware + studio software; the owner captures and exports FBX/GLB. |
| AI-from-video services (DeepMotion, Move.ai, Rokoko Vision, BlendCap) | External services | Accounts and uploads are the owner's. **CodeDen never creates an account or uploads footage.** BlendCap is noted for its offline Blender plugin: when the plugin is installed, an agent can script the Blender side. |
| Retargeting | Guidance | Unreal IK Retargeter, Maya HumanIK, Blender Rigify: retarget in the DCC/engine, then export. Blender headless can drive Rigify and glTF/FBX export when Blender is present. |
| Engine animation state machines | Project code | Agents may write AnimBP/AnimationTree state logic; review transitions by hand. |

## Accessibility

Detection is settings presence (for example `accessibility` in `project.godot`, or files with
"accessib" in their name). Guidance is generated per project, as ordinary settings code:

| Setting | What good looks like |
|---|---|
| Colour-blind modes | A mode per type (protan/deutan/tritan) **with a strength slider**, applied as a colour matrix or LUT in a shader, plus patterns/icons so colour is never the only cue. |
| High contrast | A separate theme with WCAG-checked text and UI contrast (4.5:1 body, 3:1 large text and UI shapes), not just inverted colours. |
| Full remapping | Every action, keyboard + gamepad + touch, with conflicts shown and reset to defaults. |
| Game speed | A scale from 50%-200% (or pause), applied to simulation, not only animation. |
| Screen shake | A 0-100% slider (off at 0), applied to every shake source. |
| UI scaling | 75%-200%, reflowing, not just stretching; test at 720p and 4K. |
| Subtitles | Speaker names, size/background options, on by default for story audio. |
| Audio descriptions | A separate narration track or captions for gameplay-critical sounds. |
| Difficulty and assists | Independent toggles (aim, timing, invulnerability) instead of one difficulty number where feasible. |

Engine patterns: in Godot, a project setting plus a theme variation and a `CanvasItem` shader;
in Unity, a settings asset plus URP/hand-written colour-matrix pass; in Unreal, a
`UDeveloperSettings` subclass plus a post-process material. Agents write these; a human plays
them with a colour-blind simulator before shipping.

Benchmark claims such as "GTA VI has N options" or "Wolverine has M" are **unverified marketing
claims**: do not repeat them as facts or build a checklist on them. The checklist above stands on
accessibility practice, not on any game's count.

## UI/HUD

Detected: Unity UI Toolkit by `.uxml`/`.uss`; otherwise the engine layer is known from the engine itself.

| Engine | UI systems |
|---|---|
| Unreal | UMG (widgets) and Slate (C++/editor chrome) |
| Unity | uGUI (`Canvas`, `RectTransform`) and UI Toolkit (`UXML`/`USS`) |
| Godot | `Control` nodes, `CanvasLayer`, themes |

Eight engine-neutral rules for generated UI:

1. **Anchors and containers, not absolute positions**: anchor to edges/corners and use layout containers so any resolution reflows.
2. **One scaling policy**: pick a reference resolution + scale mode (canvas scale/match, DPI scaling) and apply it consistently; don't mix pixels and points.
3. **Safe areas**: inset HUD from notches, rounded corners, punch-holes and TV overscan (read the platform's safe-area rect every frame/resize).
4. **Gamepad focus**: an explicit focus order, a visible focus ring, no dead ends, and back always cancels one layer.
5. **Screen stack**: a stack of UI layers (HUD, pause, modal, system) where only the top modal takes input and pausing is explicit.
6. **Event-driven HUD**: update on game events (signals/observers), not polling every widget every frame; batch changes.
7. **9-slice**: panels and buttons as 9-sliced sprites (or SDF) so they scale without distortion.
8. **Verify at multiple resolutions**: at least 720p, 1080p, 1440p, 4K and one ultrawide, plus the target phone aspect ratios, in both docked and handheld modes.

## Compliance and age ratings

Design-time checklist, not legal advice and not a submission service. Flag a feature early and
check the rating bodies' own questionnaires with whoever handles publishing.

**PEGI (verified from pegi.info, 12 March 2026 announcement and descriptor page; applies to new
submissions from June 2026):**

| Feature | Rating impact |
|---|---|
| Paid random items (loot boxes, gacha, card packs) | PEGI 16 by default; PEGI 18 for social casino games |
| In-game purchases with time- or quantity-limited offers | PEGI 12 (PEGI 7 if parental controls switch spending off by default) |
| NFT/crypto-linked purchases that are required, tradable or central | PEGI 18 |
| Play-by-appointment rewards (daily quests, log-in streaks) | PEGI 7; PEGI 12 if missing them loses rewards/status |
| Unrestricted communication (no block/mute, no moderation) | PEGI 18 |

**ESRB (esrb.org):** E, E10+, T, M, AO, RP, plus interactive elements (in-game purchases,
users interact, unrestricted online). **CERO (cero.gr.jp):** A (all), B (12+), C (15+), D (17+),
Z (18+ only, legally restricted in Japan). Other regional bodies (USK, ACB, GRAC) have their
own systems.

Checklist:
- [ ] List every monetization mechanic (random items, passes, timers, currency, ads) and every communication feature (chat, voice, UGC, trading, matchmaking).
- [ ] For each, note the PEGI/ESRB/CERO impact above and whether a mitigation (block/report, spending off by default, parental controls) lowers it.
- [ ] Check privacy and age gates if kids can play; the EU's kids' online safety proposals are evolving and are **unverified here beyond "check current law"**.
- [ ] Do not assume a store's IARC questionnaire gives the final rating; a console submission may be rated separately.
- [ ] AI-generated content still needs disclosure where the store or rating body requires it.

## Modding

- **Detected**: Steam Workshop config (`workshop/`, `*.workshop.json`) and Steamworks files.
- **Guidance**: Godot and other open-source engines allow shipping your own mod API; in Unreal, modding usually means shipping editor-capable builds or a plugin-based loader; Unity needs a custom SDK/AssetBundle pipeline. Design a versioned mod format, validate mod content as untrusted, and never let a mod run with the game's server credentials.
- **Distribution**: Workshop/Mod.io/Nexus uploads are manual release steps with the owner's accounts. CodeDen prepares the files and docs only.

## Live ops and telemetry

Backend SDK presence is detected from project files (PlayFab, EOS, Steamworks, Firebase, UGS,
Nakama). CodeDen ships no live-ops backend and creates no accounts.

A telemetry pattern agents can scaffold into a project - a per-frame JSON line written to a log,
shipped to whatever backend the owner already has:

```json
{"t":1734280000000,"fps":58.2,"frameMs":17.2,"drawCalls":412,"tris":218000,"texMemMB":96,
 "cpuMs":9.4,"netInKb":12.1,"netOutKb":4.0,"inputMs":0.4}
```

Rules: sample (once a second, or rolling percentiles), never send PII, gate it behind a setting
and a debug build flag, cap the file size, and upload only through the owner's backend
(Sentry/Grafana piping is an external service the owner configures). Generated telemetry is a
starting point; a human decides what is collected and what its retention is.

## Optimization budgets

Starting points, not universal truths: measure on the target device and set the project's budget
from that. CodeDen has no automatic optimizer and makes no claim to lower these numbers by
itself; an agent can wire a budget gate into checks.

| Area | Starting budget (opinionated) | Guidance |
|---|---|---|
| Draw calls | Mobile 100-300; desktop 1,000-3,000; VR lower than mobile | Batch/merge materials, use instancing, atlases and GPU-driven pipelines where the engine supports them. |
| Triangles | Mobile 100k-500k visible; desktop 1M-5M | LODs with screen-size thresholds, occlusion culling, impostors. |
| LOD | 3-4 levels, 50%/25%/10% triangles | Hysteresis on the switch distance; LOD bias setting for weak GPUs. |
| Textures | Mobile ASTC (4x4-6x6); desktop BC7/BC5/BC3 | Compress offline in the engine's importer, power-of-two mips, cap the largest atlas. |
| Instancing | Every repeated prop | Check the engine's instancing path actually batches (profiler, not hope). |
| Upscalers | FSR/DLSS/XeSS as an option | Verify UI and text stay sharp; keep a native fallback. |
| Thermal | Sustain, not peak | Measure 15-30 minutes on a phone/handheld/Steam Deck; cap frame time and resolution before the OS throttles. |
| Memory | Leave headroom for the OS | Textures and audio dominate; stream, don't preload a whole game. |

A CI gate template (project code, not a CodeDen feature): export a JSON stats file from the
engine or a capture tool, then:

```yaml
- name: Budget gate
  run: node check-budget.mjs stats.json --max-draw-calls 1200 --max-triangles 2000000
```

The agent writes `check-budget.mjs` against the project's stats format; CodeDen runs it as a
command check. There is no invented "auto-optimization": the gate fails a build, a human fixes it.

## Platform specifics

| Platform | What matters | Cross-reference |
|---|---|---|
| Windows | DX12/DX11 + Vulkan, MSVC toolchain, Steam/Epic/GOG builds, no console SDK | This matrix |
| macOS | Metal, Xcode command-line tools for `metal`, notarization for distribution | iOS/macOS toolchain matrix (sibling session eeee66aa) |
| iOS | Metal, Xcode, App Store signing and review | iOS toolchain matrix (eeee66aa), App Store session |
| Android | Vulkan/GLES, Gradle, ASTC, Google Play signing and review | [Android toolchain](android-toolchain.md), Play Store session |
| Linux / Steam Deck | Vulkan, Wayland/X11, Proton for Windows builds, Steam Deck Verified process | Linux toolchain matrix (sibling session c6e7944d) |
| Consoles (Switch, PlayStation, Xbox) | NDA'd SDKs, devkits, submission portals | **Unavailable to CodeDen, permanently**: CodeDen can never provide an SDK or devkit. See the console store section. |

Steam Deck: a Linux handheld; Vulkan; the store's compatibility review is Valve's. EAC Linux v2
does not currently support Steam Deck (Epic FAQ, verified above), which matters when a game
ships EAC on Linux.

## Nintendo pipeline

### Official (docs-only; unavailable to CodeDen)

Nintendo's official pipeline needs a **Nintendo Developer Portal account, an NDA and a devkit**.
CodeDen can never provide any of them, and this fork ships no Nintendo SDK material.

| Item | Status |
|---|---|
| Developer Portal / NDA | External: apply yourself; CodeDen never orders hardware or creates accounts. |
| SDKs: NVN2 (Switch 2), NVN (Switch 1) | **Unavailable**: proprietary, NDA material. Never redistributed by CodeDen, never referenced as a build input. |
| Devkits | **Unavailable**: hardware from Nintendo only. |
| Lotcheck certification | External: Nintendo's guide is under NDA; see the design checklist below. |
| eShop revenue | External: Nintendo's terms. |
| Unity/Unreal Nintendo SDK plugins | Detection rows only: if the licensed plugin is in the project, CodeDen sees the files; it never installs or licenses it. |

**Access-request status is unverified.** The brief says Nintendo is not accepting new Switch 2
developers as of Nov/Dec 2026 while Switch 1 requests are still accepted. This moves monthly and
the only source is developer.nintendo.com behind sign-in: do not repeat it as fact. Check the
portal.

### Lotcheck design checklist (a design aid, not the guide)

The NDA'd Lotcheck guide is authoritative; these are the recurring design areas it checks, so an
agent can audit a build before submission:

- [ ] Button terminology: Nintendo's labels (A/B and confirm/cancel placement) match the console's convention, and on-screen prompts follow the region's controller.
- [ ] Localisation glyphs: every supported language renders (fallback font covers CJK, accents, RTL where required), no missing-glyph boxes.
- [ ] Sleep/wake and suspend/resume: the game survives the console sleeping mid-action, resumes audio/input, and reconnects controllers.
- [ ] Save behaviour: saves are atomic, survive power loss, show progress, handle a full/failed save, and never corrupt on suspend.
- [ ] Controller disconnect/reconnect and the home button are handled without losing progress.
- [ ] Error screens for no-network, no-storage, docked/handheld switches and a lost account match the platform's requirements.
- [ ] The age rating and regional content rules match what was submitted.

### Homebrew (devkitPro), the executable slice

devkitPro is a free, open-source homebrew toolchain. CodeDen detects it (`DEVKITPRO` or
`C:\devkitPro`/`/opt/devkitpro`, `dkp-pacman`, `devkitA64`/`devkitPPC`) and the project markers
(`Makefile` with `switch_rules`/`wii_rules`, `CMakeLists.txt` with `switchvars`/`wut.cmake`,
`meta.xml`), then suggests the build as a normal check. It never installs devkitPro.

| Target | Toolchain and output | Notes |
|---|---|---|
| Switch 1 | libnx + devkitA64 → `.nro` | `switch_rules` Makefile: `make -j`. Launchers: Homebrew Menu / Atmosphere. |
| Switch 2 | libounce/OunceVK/libkaihen via ounce-devkit (brief) | **Unverified ecosystem claims**: versions, firmware limits and the libnx→libounce swap move fast. Verify from the upstream repos before documenting a build. Launchers: kaiHEN/Ounce (scene). |
| Wii U | wut + devkitPPC → `.rpx` (and `.wuhb` packaging) | **Footgun**: configure with `powerpc-eabi-cmake`, not plain `cmake` (plain cmake does not load `wut.cmake`). Launchers: Aroma, Homebrew App Store. |
| Wii | libogc + devkitPPC → `.dol` | `wii_rules` Makefile: `make`. `wiiload` deploys over the network (a user command). The IPC architecture is asynchronous: never block the video/IPC thread. Launcher: Homebrew Channel. |

devkitPro runs on Windows (native or MSYS2), Linux and macOS; detection follows PATH like any
other toolchain (the Linux matrix covers the distro side).

### Hard boundaries

- **No CFW/exploit installation or execution** by CodeDen: Atmosphere, kaiHEN, ns2jb and similar are user-side console modification, mentioned in docs only.
- **No backup/game-dump loading support** of any kind (NSP, XCI, NUP and the like): out of scope entirely.
- **No redistribution of Nintendo SDK binaries or docs.** Leaked SDK material is explicitly not for development and CodeDen will not touch it.
- **No devkit ordering or account automation.**
- Emulators (Eden, Yuzu, Ryujinx, Cafe HLE) are presence detection and docs rows only: CodeDen configures none.

## Xbox pipeline

### Hardware tiers (budgets are targets, not verified specs)

| Console | Role for budgets | Notes |
|---|---|---|
| Xbox One / One S | Minimum tier | The weakest GPU/memory: if it holds the frame, everything does. |
| Xbox One X | Last-gen enhanced | More GPU, same generation CPU. |
| Series S | The optimisation baseline the brief names | 1440p-class target, less memory/bandwidth than Series X: design to it. |
| Series X | High tier | 4K-class target. |

The exact FPS targets, memory sizes, draw-call ceilings and bandwidth numbers are the brief's
claims and platform documentation's, **unverified here**: read the current
Microsoft GDK docs for the authoritative figures. What holds regardless: make Series S the
baseline, profile per console, and gate memory by the smallest target.

### Public GDK (PC / Game Pass), the detection slice

The public Microsoft GDK is free (github.com/microsoft/GDK) for PC and Game Pass targets. CodeDen
detects a GDK install (`GameDK`/`GameDKLatest` or `%ProgramFiles%\Microsoft GDK`), the Windows
SDK (`%ProgramFiles(x86)%\Windows Kits\10\Include`), MSBuild and `dxc`, and lists them in
Settings → Game toolchain. PC builds run through the ordinary session rails (MSBuild or
`cmake --build`) as command checks. It detects a `MicrosoftGame.config` as a GameCore project
marker.

### GDKX (consoles, NDA)

GDKX is NDA-bound (aka.ms/gdkdl) and needs **ID@Xbox enrollment**. CodeDen never downloads GDKX,
never automates enrollment or activation, and never orders a devkit or an activation code. The
brief's claims - retail consoles becoming devkits on 2 Dec 2026, the 3 Dec 2026 concept-approval
change, and Device Portal details - are **unverified here**: check Microsoft's ID@Xbox and GDK
docs before relying on a date or policy.

Dev Mode / Device Portal (if the owner has it) is a user-provided URL: CodeDen probes nothing by
default and automates no activation codes. UWP sideloading (`.msix` through the portal, Visual
Studio remote deploy) is documented as a manual path only.

### Graphics pipeline

- `dxc` is detected; standard `dxc` compiles are session commands.
- `xdxc.exe` (the ACO compiler) and the claims around it (4-5× compile speed, runtime gains,
  Series-only) are the brief's: **unverified**, treat as guidance and confirm with the GDK docs.
- Xbox One falls back to the standard compiler: guidance only.
- DirectStorage 1.4, Zstd/GDeflate, GACL 1.2 conditioning and their release dates are
  **unverified here**: check Microsoft's docs. The guidance stands: Series X/S asset pipelines can
  use DirectStorage (ship `DStorage.dll` as the docs say); Xbox One is CPU loading.
- Platform APIs (GameInput with sideloading, XAudio2/XAPO, GameCore Xbox Live, Game Bar, Smart
  Delivery) are detected by project reference and documented; CodeDen bundles none.

### Certification and submissions

- XR requirements (the brief cites v16.7) are **unverified**: the current Xbox Requirements doc is authoritative.
- **Submission Validator** as a CI gate is a documented pattern that runs only when GDKX is present: CodeDen can wire the command, never the SDK.
- XR questionnaire auto-fill from game metadata: pointers only; the questionnaire is a human submission step.
- Partner Center submission is a manual step with the owner's account. FSR 4.1.2 (Lite on Series S, Full on Series X) is **unverified** guidance.

## PlayStation pipeline

### Official (docs-only; unavailable to CodeDen)

The **Orbis SDK is NDA-bound**: it comes from the PlayStation Partners portal after an NDA and
GDPA, and concept approval. CodeDen never applies, signs, orders a kit or reads the SDK. A
public "Orbis headers" repository is a reference only: headers are not a buildable SDK, and
CodeDen treats it as documentation.

| Item | Status |
|---|---|
| Orbis SDK (PS4/PS5) | **Unavailable**: NDA material. Never redistributed or used as a build input. |
| Devkits | **Unavailable**: PlayStation ships **loaner** dev/test kits (the brief says returnable after 2 years, additional kits paid) - **unverified here**; retail consoles **cannot** be dev kits (unlike the Xbox ID@Xbox claim). |
| TRC certification | External: NDA-bound. See the test-plan guidance below. |
| Engine plugins (UE, Unity) | Licensed-install detection rows only. |
| Godot | **No official PlayStation plugin.** Community ports are uncertified and external; CodeDen documents, never ships them. |
| Store | External: Partners portal submission, cert cycle, revenue share (**the 30% figure is unverified here**). |

### TRC-style compliance test plan (public categories only)

The Technical Requirements Checklist itself is NDA-bound, and the brief's R4001-style IDs are
**unverified claims**: CodeDen does not reproduce purported requirement IDs or text as fact.
What is publicly described maps to these categories, each turned into test cases by an agent:

| Category | Test cases the agent can write into a plan |
|---|---|
| Lifecycle/suspend | Enter rest mode mid-gameplay, mid-save, mid-match; resume and verify state, audio, input and network recovery. |
| User switch | Another user takes the pad; the game shows its pause/profile flow and never leaks the first user's save or online identity. |
| Atomic saves | Kill the process during a save; the previous save stays loadable (write temp, fsync, rename). Corrupt-save handling with a recovery UI. |
| Trophies | The mandatory set (including a Platinum when the platform requires one) is present, unlockable, ordered and never blocked by a network error: a trophy is earned locally and synced later. |
| Network prompts | Going offline mid-session: a clear prompt, a retry and no data loss. |
| Button terminology | The region's confirm/cancel convention (Cross/Circle difference) is respected in UI and prompts. |
| Localisation completeness | Every supported language renders, including glyph coverage and text expansion. |
| Accessibility | Platform a11y API presence (screen reader, text size), plus the settings from the Accessibility section. |

Project-code patterns behind the checklist (agents write these; a human tests on hardware):

- **Atomic save**: write `path.tmp`, flush/fsync, close, then rename over `path` (keeping the
  previous file as `.bak`). Test by killing the process mid-save and loading again.
- **Trophy presence**: a test that reads the trophy configuration and asserts every required id
  (including the Platinum where the platform requires one) exists exactly once, and that a
  network failure never loses a locally earned trophy.
- **Rating display**: assert the in-game rating splash and the store metadata show the submitted
  rating and descriptors for each region, from one source of truth.

The brief's "15-20 business day certification cycle" is **unverified here**: plan it as a
scheduling assumption only. The test matrix (six variants: PS4, PS4 Slim, PS4 Pro, PS5, PS5 Slim,
PS5 Pro) is documented as manual device testing: CodeDen runs none of it without a loaner kit.
Edge cases worth 50-cycle runs per variant: rest mode, user switch, controller disconnect,
network loss, storage full, corrupt save.

### GPU, shaders and tiers

Vulkan on the consoles with GLSL → SPIR-V: `glslangValidator`/`spirv-cross` are detected when
present (cross-ref the shader section). Per-tier FPS/memory/draw-call budgets for PS4 → PS5 Pro
are **the brief's numbers, unverified here**: measure on the target. PS5 Pro features (PSSR,
enhanced ray tracing, Wi-Fi 7) are **vendor claims to verify** against Sony's current docs before
planning around them.

Platform API guidance rows (project-code patterns, never bundled): PSN trophies/saves/multiplayer,
DualSense (adaptive triggers, haptics, mic, speaker, touchpad), Tempest 3D audio, Activities/Game
Hub, VRR. Presence is detected in engine plugin configs only.

### Homebrew (build-only slice)

Local compilation is detected and can run through the checks rails: PS4 via devkitPro's PS4SDK
(`ps4vars.sh` sourced first, producing `.elf`/`.pkg`) and PS5 via the PS5 payload SDK
(Clang/LLD, `PS5_PAYLOAD_SDK`; versions and firmware limits are **unverified**, check upstream).
CodeDen detects the toolchains and project markers; it does not install them.

**Explicitly out of scope**: HEN/jailbreak installation or execution (GoldHEN, Specter, BD-J
loaders), payload deployment to consoles (elfldr/websrv network loading is a user manual step,
documented only), backup/pkg-installer piracy paths, and leaked SDK material. Emulators (RPCS3,
ShadPS4) are presence/docs rows only.

## Unified testing pipeline

One tiering model across every toolchain (game, web, Android, iOS, Linux, Roblox). Don't duplicate
a platform's own rows: cross-link its matrix.

| Tier | Budget | What runs | Honesty |
|---|---|---|---|
| 1. Fast feedback | < 5 min | Lint/static per language (luau-analyze, gdscript linter, tsc), typecheck, unit tests, compile-only builds | Supported by the existing checks rails. |
| 2. Integration | < 30 min | Package builds per platform (.xpkg validator, .aab, .ipa via xtool, .rbxlx via Rojo, musl static, .nro/.rpx/.dol via devkitPro), perf benchmarks vs budgets | Build commands only where the tool exists; the validator is the platform's. |
| 3. E2E cross-platform | Hours | Playwright 3 engines + visual + axe + Lighthouse; Espresso/Maestro; XCUITest via x86Sim; GameInput/Game Bar on a devkit; Roblox Luau Execution cloud smoke; Nintendo headless (if the owner has one) | Many are external runners; CodeDen documents and scaffolds, it runs none of the store services. |
| 4. Device-specific nightly | Nightly | Firebase Test Lab, BrowserStack real Safari, retail-hardware/CERT simulation for Xbox, Docker distro matrix (13-24), Roblox Device Simulator | All external/manual: accounts, hardware and services are the owner's. |
| 5. Release gate | Per release | Certification checks per store (Submission Validator, Play Pre-Launch, App Store Connect validation, Luau Execution + DataStore, full Lighthouse), a11y audits per platform, perf budgets (Core Web Vitals, cold start, FPS), security scans (Snyk/ZAP/Trivy/MobSF), sign+upload per store API | Signing, uploads and certifications are manual steps from the platform sessions. |

Principles:
- One tier per concern, with a published budget and an owner; a flaky tier is quarantined, not
  retried forever.
- Fast tiers gate every change; slow tiers gate releases and run nightly.
- Everything above Tier 2 needs credentials or hardware the owner provides. CodeDen never
  creates accounts, spends money or uploads a build.
- CodeDen generates workflow YAML only as a project file the user asked for, through the normal
  approval rails; it never writes CI workflows silently.
- This repository's own tiers: pull-request CI runs typecheck, lint, the fast tests and the build;
  the nightly end-to-end workflow (#137) owns the e2e and slow suites on main. New game pipeline
  templates belong in a game project, not in this repo's own CI.

## CI/CD tiers

| Tier | Typical stack | What CodeDen gives |
|---|---|---|
| Indie | GitHub Actions (or GitLab CI), Git LFS, Godot/Unity/UE on a self-hosted runner | A workflow template (below) with LFS caching, headless import/check/export, artifact upload. |
| AA | TeamCity or Jenkins, Perforce or Git LFS, licensed Unity/UE agents | Guidance and project checks (`game` checks or plain commands); pipeline config is the studio's. |
| AAA | Unreal Horde, Incredibuild, Perforce, console build farms | Documented as external; CodeDen never provides Horde/Incredibuild/console toolchains. |

VCS: **Git LFS** is detected (`git-lfs`, `.gitattributes`). Track binaries (`*.fbx`, `*.psd`,
`*.wav`, `*.blend`, `*.uasset`, large textures) *before* committing them; LFS has storage
quotas. **Perforce** is the usual AAA VCS and is external enterprise tooling: CodeDen has no
Perforce integration; use its CLI or workspace in a command check if the studio has it.

An indie GitHub Actions template (adapt names; Godot shown):

```yaml
name: game-ci
on: [push, pull_request]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { lfs: true }
      - name: Git LFS cache
        uses: actions/cache@v4
        with:
          path: .git/lfs
          key: lfs-${{ hashFiles('.gitattributes') }}
      - uses: actions/setup-dotnet@v4   # only for Godot C#
        with: { dotnet-version: '8.x' }
      - name: Fetch Godot (pin the version; this is the CI's job, not CodeDen's)
        run: |
          curl -L -o godot.zip https://downloads.godotengine.org/?version=4.8&flavor=stable&slug=linux.x86_64.zip
          unzip -q godot.zip && chmod +x Godot_* && mv Godot_* godot
      - name: Import and check
        run: ./godot --headless --path . --import && ./godot --headless --path . --quit
      - name: Export
        run: mkdir -p build && ./godot --headless --path . --export-release "Linux/X11" build/game
      - uses: actions/upload-artifact@v4
        with: { name: game, path: build }
```

Notes: CI downloads the engine (a runner doing its own install, not CodeDen); licensed Unity/UE
jobs need a self-hosted or licensed runner with the licence already activated by the owner. Never
put Unity licence files or store credentials in code; use the CI's secret store.

## Testing and profiling

- **Engine profilers**: Godot's debugger/profiler, Unity Profiler, Unreal Insights - human tools, run by the owner; agents may read exported captures.
- **GPU/CPU capture**: RenderDoc, PIX, Perfetto (detected presence-only; see the Android matrix for Perfetto). Superluminal/Instruments are external.
- **Headless tests**: the engine's own test runner through a game check (Godot `-s`, Unity `-runTests`), or the project's test command.
- **Replay tests**: record deterministic input/state traces in the game and replay them in CI; compare checksums and golden screenshots with a tolerance. Agents can write the recorder and comparer; a human decides which replays are the release gate.
- **Crash reporting**: Sentry/Crashlytics config is detected and is app-level guidance - the owner creates the project and DSN. CodeDen never uploads symbols or crash dumps.

## AI usage boundaries

Prominent because it is the part that costs people the most when skipped:

| Agents may do | Agents may draft, a human must review | Agents must never do |
|---|---|---|
| Boilerplate, project scaffolding, build scripts | Netcode, replication and prediction | Bundle, configure or bypass anti-cheat or kernel drivers |
| Shaders and shader plumbing (validated with the project's compiler) | Save-state format and migration | Integrate a console SDK or use a devkit (NDA; CodeDen can never provide one) |
| Tooling: importers, exporters, asset validators, telemetry scaffolding | Audio timing, beat sync, lipsync, mix decisions | Accept a licence, create an account, buy anything |
| Prototypes, small game jams, UI layout drafts | Difficulty, economy and monetization tuning | Upload a build to a store, Workshop or Roblox |
| Docs, tests, replay harnesses, accessibility toggles | Accessibility settings before a human plays them | Ship generated mocap, ratings or legal claims without human review |

The brief's line is kept exactly: **never netcode, audio timing or save-state without human
review.** The same goes for anything that spends money or publishes.

## Distribution and monetization

| Channel | CodeDen can | CodeDen cannot (owner's account and manual step) |
|---|---|---|
| Steam | Prepare builds, Steamworks config docs, depot scripts | Create the partner account, pay the fee, upload via SteamPipe, set the store page |
| Epic Games Store | Prepare builds and packaging docs | Sign the agreement, upload, configure the store |
| GOG / itch.io | Prepare builds and metadata | Create the account, upload, set pricing |
| Mobile stores | Prepare the project; see the iOS/Android matrices | Sign, submit, manage the developer account (Apple/Google) |
| Roblox | Prepare Rojo files and place assets | Publish, set monetization, withdraw via DevEx |
| Consoles | **Nothing beyond docs** | Everything: the SDK, devkit, certification and store are NDA'd and gated. **CodeDen can never provide a console SDK or devkit.** |

Monetization guidance: the *rating* and *store* consequences of your monetization belong in the
design review (see Compliance); the *implementation* (IAP, entitlements, receipts, refunds) is
netcode-adjacent money code and always needs human review.

## Detection and execution in CodeDen

The runner probes the machine bounded and read-only (`game.detect` runner command, cached for
60 seconds, no polling), and the server exposes it at
`GET /api/toolchain/game` (`?projectId=...&refresh=1` to probe again). Settings → Game
toolchain shows it: engines and their build capability, exact blockers, Blender/REAPER, git-lfs,
middleware presence, shader/profiler tools and platform toolchains - with no install buttons.
`gameBuild` is the engine capability; homebrew platform toolchains (devkitPro, GDK,
PlayStation homebrew) are their own entries under `platforms`.

What is probed, exactly:
- **Project markers** in the project folder, walking at most depth 4 and 4,000 files, skipping
  `.git`, `node_modules`, `Library`, `Intermediate`, `Saved`, `build`, `dist` and other caches.
- **Editor/build tools on PATH** (`godot`, `Unity`, `RunUAT`, `blender`, `reaper`, `dxc`,
  `glslangValidator`, ...), plus Unity Hub's and Epic's default install folders when PATH has
  nothing. No other disk locations are searched.
- **Platform toolchains**: `DEVKITPRO` (or its default folder), `PS4SDK`/`PS5_PAYLOAD_SDK`,
  `GameDK`/`GameDKLatest` (or the GDK's default folder), and the Windows SDK version folders.
  Their compilers and package managers are looked up on PATH or in those roots.
- **Version probes**: short `--version`-style runs with a 5 s timeout (up to 15 s when the
  machine is loaded, from the OS load average where it exists), for Godot, Blender, git-lfs and
  the shader compilers. Unity, Unreal and GUI tools are not probed: launching them would not
  be safe.
- **Bounded text reads** only for: `.gitattributes`, `project.godot` and
  `Makefile`/`CMakeLists.txt` (platform markers).
- **Nothing is installed, downloaded, written, licensed or polled.**

Game checks in `.codeden/project.json` are executed as an argv (cross-spawn, never a shell), so
preset names and paths with spaces or quotes stay single arguments:

```json
{ "checks": [
  { "game": { "engine": "godot", "action": "export-release", "preset": "Windows Desktop", "output": "build/game.exe" }, "timeoutSec": 900 },
  { "game": { "engine": "unity", "action": "test", "testPlatform": "EditMode" } },
  { "game": { "engine": "unreal", "action": "build", "platform": "Win64", "configuration": "Shipping", "output": "Build" } }
] }
```

A game check whose engine is not installed fails before starting anything, with the exact
reasons from detection (for example "Unity editor not found...", "CodeDen never installs Unity or
manages its licence..."). Godot export checks create the output folder inside the project and
refuse a path that escapes it.

## Licences

| Thing | Licence / terms | CodeDen |
|---|---|---|
| Godot | MIT, no royalties | Never bundles the engine |
| Unity | Commercial; Personal free under $200K revenue+funding, Pro per seat | Never installs or licenses it |
| Unreal Engine | Commercial; 5% royalty after $1M per product, $1,850/seat/year non-game | Never installs or licenses it |
| GameMaker | Commercial; free non-commercial, one-off commercial licence, console subscription | Never installs or licenses it |
| Defold | Defold License (Apache-2.0-derived, source-available) | Never bundles it |
| Roblox | Proprietary platform; DevEx payout terms | Never manages accounts |
| Blender | GNU GPL (free software) | Runs it as an external process only; never links it |
| REAPER | Commercial DAW (evaluation licence) | Detected only |
| Wwise / FMOD | Commercial, free indie tiers | Never bundles their SDKs |
| Jolt / Recast / PhysX / Nakama | MIT / zlib / BSD-3-Clause / Apache-2.0 | Guidance only |
| Havok / Photon / PlayFab | Commercial services | Guidance only |
| Steamworks / EOS | Free SDKs under Valve's/Epic's terms | Never ships credentials |
| Console SDKs | NDA | **CodeDen can never provide them** |

## Verification log

What was checked against a primary source for this document, and what was not:

| Claim | Status | Source |
|---|---|---|
| Godot 4.8 is current stable (10 Dec 2026); Godot 4.7 was the brief's version | Verified | godotengine.org/download/windows |
| Godot CLI flags (`--headless`, `--path`, `--quit`, `--import`, `-s`, `--export-release`) and that export needs templates | Verified | docs.godotengine.org command-line tutorial |
| Godot is MIT | Verified | godotengine.org/license |
| Unity batchmode arguments and licence activation need | Verified (arguments); licence requirement per Unity docs | docs.unity3d.com CommandLineArguments; docs.unity.com licence activation |
| Unity Personal $200K threshold and Pro requirement | Verified | unity.com/products FAQ |
| Unity Pro $2,310/seat/year | Reported (secondary: 2026 price coverage) | unity.com store page not fetched; mark unverified price |
| Unreal 5% royalty after $1M, Epic-store royalty-free, $1,850/seat/year non-game | Verified | unrealengine.com/license |
| Unreal Engine 5.8 is the latest | Unverified patch level | Brief + 2026 State of Unreal coverage (secondary) |
| RunUAT `BuildCookRun` is the packaging command | Verified | dev.epicgames.com Build Operations |
| GameMaker free non-commercial, $99.99 commercial, console subscription | Verified as published | gamemaker.io/get and its FAQ |
| Defold free with the Defold License | Verified | defold.com/license |
| Roblox DevEx $0.0038/Robux, 30,000 minimum | Verified | create.roblox.com DevEx docs |
| EAC Linux v2 uses eBPF + systemd, no kernel module; Steam Deck unsupported | Verified | onlineservices.epicgames.com EAC Linux v2 posts (Oct/Dec 2026) |
| PEGI June 2026 categories (random items 16, time-limited 12, NFTs 18, unrestricted comms 18, play-by-appointment 7/12) | Verified | pegi.info announcement (12 Mar 2026) and descriptor page |
| ESRB categories, CERO A-Z | Verified | esrb.org; cero.gr.jp |
| Blender `--background --python` | Verified | docs.blender.org command-line arguments |
| REAPER `-renderproject` | Unverified officially: community sources only | REAPER forum/blog; use with a timeout |
| GTA VI / Wolverine accessibility option counts | Unverified marketing | Not used as a basis |
| EU kids online safety act details | Unverified here | Check current law |
| Wwise/FMOD/Photon/PlayFab pricing tiers | Unverified: vendor pages change | Check each vendor before budgeting |
| Nintendo Switch 2 developer access status (brief: closed Nov/Dec 2026, Switch 1 open) | Unverified: developer.nintendo.com is behind sign-in and changes monthly | Do not repeat as fact |
| Nintendo SDK names/versions (NVN2, NVN), Lotcheck requirements | NDA material: not checkable, not reproduced | Official Nintendo documents only |
| PlayStation TRC requirement IDs (R4001-style) | Unverified claims | Not reproduced; public categories only |
| PlayStation loaner-kit terms (2 years), 30% store share, 15-20 business day cert cycle | Unverified here | PlayStation Partners terms |
| Xbox hardware specs and per-console budgets, XR v16.7, `xdxc` gains, DirectStorage 1.4 dates, retail-console-as-devkit and concept-approval changes | Unverified here | Microsoft GDK/ID@Xbox docs |
| Public Microsoft GDK is free for PC/Game Pass | Unverified here (the brief says so; the repository is github.com/microsoft/GDK) | Check the GDK docs |
| devkitPro is a free, open-source homebrew toolchain (Switch/Wii U/Wii) | Unverified here (well-known project; not a Nintendo SDK) | devkitpro.org and its GitHub org |
| PS5 payload SDK versions and firmware limits | Unverified: moves fast | Upstream repository |
| Substance Painter/Designer/Sampler 12.2 features (cage painting, continuous rebake, OpenPBR) | Unverified: vendor release notes | Adobe docs |
| Meshy/Tripo/Rodin/Triverse output licences and commercial terms | Unverified: each service's terms | Check before shipping AI-generated assets |

The CodeDen side of this document is the fork's own work: detection and game checks are in
`apps/runner/src/game/`, the server's report service in `apps/server/src/services/toolchains/`,
their contracts in `packages/contracts/src/game-toolchain.ts`, and Settings → Game toolchain
shows the report. None of it installs, downloads or licenses anything.
