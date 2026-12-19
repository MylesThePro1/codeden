# Roblox toolchain

How CodeDen works with a Roblox experience: Luau as the language, Rojo as the
file-sync and build tool, the Studio MCP server as the way an agent drives
Studio, and Open Cloud as the REST surface for everything outside it.

This document is the contract. It says what CodeDen supports itself, what it
only guides you through, what is planned, and what cannot be done yet and why.

**Verified on 2026-12-18** against the sources named in each row. Anything that
could not be checked is marked **unverified** with the reason and is not
presented as fact. Anchor for this work: fork issue
[#305](https://github.com/MylesThePro1/codeden/issues/305) (Source G2 of the
fork master plan, session `a4c3f9e0`).

## The matrix

CodeDen role:

- **supported** - CodeDen does it in this slice, or the repository ships the code to.
- **external** - the tool or service does it; CodeDen documents the workflow and
  gets out of the way. Not a CodeDen feature.
- **planned** - designed, not in this slice.
- **unavailable** - blocked; the blocker is named.

Verification:

- **verified** - checked against the primary source named in the row.
- **pending** - not checked yet; the row is the brief's item, nothing more.
- **unverified** - could not be checked; the reason is in the unverified register.

### G2.1 Luau

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 1 | Luau language and gradual type system (`--!strict`) | external | verified | `luau-lang/luau` (MIT, public): the repo ships the `luau` REPL and the `luau-analyze` type checker and linter; language docs at luau.org |
| 2 | Editor tooling: luau-lsp, StyLua, Selene | external | verified | `JohnnyMorganz/luau-lsp` (MIT), `JohnnyMorganz/StyLua` (MPL-2.0), `Kampfkarren/selene` (MPL-2.0); re-checked 2026-12-19 |
| 3 | `task` scheduler and performance idioms | external | pending | Roblox engine documentation (create.roblox.com); not fetched yet |

### G2.2 Rojo

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 4 | Project files, sourcemap sync, `rojo serve`, `rojo build`, package and model layout | external | verified (anchor) | `rojo-rbx/rojo` (MPL-2.0) re-checked 2026-12-19; not installed on this box |
| 5 | Rojo Studio plugin (the Studio side of `rojo serve`) | external | pending | Studio plugin flow; not exercised (no Studio on this box) |

### G2.3 Studio MCP

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 6 | Built-in Studio MCP server | external | verified | create.roblox.com/docs/studio/mcp (2026-12-18): built into Roblox Studio, runs as a local process, stdio transport |
| 7 | Tool surface | external | verified | Same page: scripts (`script_read`, `multi_edit`, `script_search`, `script_grep`); data model (`search_game_tree`, `inspect_instance`, `subagent`); Luau (`execute_luau`, with an Edit, Client or Server datamodel); playtesting (`get_studio_state`, `start_stop_play`, `get_console_output`, `screen_capture`); input simulation (`character_navigation`, `user_keyboard_input`, `user_mouse_input`); places (`list_place`, `open_place`, `save_place`, `close_place`); asset generation and upload; `http_get`, `skill`, `submit_feedback` |
| 8 | Several Studio instances at once | external | verified | Same page: every tool call takes a `studio_id`; `list_roblox_studios` lists connected instances (name, Studio instance ID, place ID) |
| 9 | Client setup | external | verified | Same page: quick connect lists Antigravity, Codex CLI, Claude Code, Claude Desktop, Cursor, Gemini CLI, VS Code; JSON config on Windows is `cmd.exe /c %LOCALAPPDATA%\Roblox\mcp.bat`, on macOS `/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP`; any stdio client works |
| 9a | Studio MCP client presets (JSON and CLI) | external | verified | Same page. JSON: `{"mcpServers":{"Roblox_Studio":{"command":"cmd.exe","args":["/c","%LOCALAPPDATA%\\Roblox\\mcp.bat"]}}}` on Windows, `{"mcpServers":{"Roblox_Studio":{"command":"/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP"}}}` on macOS. CLI: `cmd.exe /c %LOCALAPPDATA%\Roblox\mcp.bat`, or `/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP`. Quick connect covers the clients in row 9 |
| 10 | Open Cloud through MCP (`open_cloud_invoke`) | external | verified | create.roblox.com/docs/studio/mcp-open-cloud: the client calls `https://apis.roblox.com` endpoints without creating or pasting an API key; Studio manages access and the client never sees or handles credentials |
| 11 | Permissions for MCP Open Cloud calls | external | verified | Same page: per game, saved to the Roblox account, enforced by Studio. Access levels Safe / Balanced / Full / Custom; permission sections map to Open Cloud scopes; upload folders must be approved; data-store access goes through `execute_luau` with separate scopes; HTTP requests need the Network capability and a domain allow list; some scopes cannot be granted to MCP clients |
| 12 | Standalone Rust MCP server | external (archived) | verified | `Roblox/studio-rust-mcp-server` (MIT): archived 2026-04-03; its README points to the built-in Studio MCP server as the recommended path |
| 13 | CodeDen connects to the Studio MCP server | planned | pending | No CodeDen Roblox MCP integration exists today |

### G2.4 Open Cloud API

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 14 | REST API reference (by feature and by domain) | external | verified | create.roblox.com/docs/cloud: Open Cloud exposes Roblox resources over REST, documented by feature and by base URL domain |
| 15 | API-key authentication (`x-api-key`) | external | verified | create.roblox.com/docs/cloud/auth/api-keys: all Open Cloud APIs need a key with valid permissions |
| 16 | OAuth 2.0 | external | verified (linked) | The Cloud reference names OAuth 2.0 as the other recommended auth path (`/docs/cloud/auth/oauth2-overview`); the page was not fetched |
| 17 | API-key hygiene | external | verified | API-keys page: least-privilege scopes, optional per-experience restriction, CIDR IP restriction, expiration, 60-day auto-expiry for unused keys, dedicated alternate account for group automation, secrets manager or the Roblox Secrets Store, never commit a key |
| 18 | Webhooks | external | verified (linked) | The Cloud reference points to `/docs/cloud/webhooks/webhook-notifications` for event notifications such as refunds and subscription changes |
| 19 | OpenAPI descriptions | external | verified (linked) | The Cloud reference points to `/docs/cloud/reference/openapi` |
| 20 | Rate limits and common API patterns | external | pending | `/docs/cloud/reference/patterns` not fetched yet |
| 21 | `HttpService` in-game requests | external | verified (linked) | In-game HTTP can reach a subset of Open Cloud endpoints (`/docs/cloud-services/http-service`) |
| 22 | CodeDen Open Cloud client (keys, endpoints) | planned | pending | No code in this slice |

### G2.5 CI

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 23 | Headless builds | external | pending | `rojo build` is the documented path; not exercised |
| 24 | TestEZ-style unit tests | external | pending | Not resolved yet |
| 25 | Luau outside Studio | external | pending | The Luau repo ships CLI binaries (`luau`, `luau-analyze`); a test runner is a separate decision |
| 26 | GitHub Actions runners and artifact upload | external | pending | `actions/runner` was verified in the fork master plan; no Roblox workflow written yet |
| 27 | Open Cloud deployment of places | external | pending | Open Cloud is verified as a REST surface; the place-publish flow itself is not fetched |

### G2.6 Performance gates

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 28 | MicroProfiler | external | pending | Roblox vendor docs; not fetched |
| 29 | Developer console | external | pending | Roblox vendor docs; not fetched |
| 30 | FPS, memory, instance and network stats, per-frame budgets, automated captures and thresholds | external | pending | Needs a design pass; Studio MCP `screen_capture` and console output are the likely hooks |

### G2.7 2D and character

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 31 | 2D: ScreenGui, UDim2, layouts, sprite sheets, image labels | external | pending | Roblox UI docs; not fetched |
| 32 | Character: Humanoid, R6/R15, HumanoidDescription, custom rigs, movement | external | pending | Roblox engine docs; not fetched |

### G2.8 Animation

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 33 | Animation Editor, clips and keyframes, IKControl, animation events, upload and moderation, retargeting, third-party animators | external | pending | Roblox vendor docs; Studio MCP has `generate_animation` (R15 from a prompt, R6 to R15 from an asset ID) |

### G2.9 Monetization and DevEx

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 34 | Game passes, developer products, Marketplace, subscriptions, Premium payouts, Robux pricing, DevEx eligibility and rates, revenue share, analytics | external | pending | Roblox vendor docs; rates change, so re-check before quoting. No account automation: CodeDen never creates products or moves money |

### G2.10 Plugins

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 35 | Studio plugins in Luau: `plugin` API, toolbar and dock widgets, publishing, permissions, plugin security boundaries | external | pending | Roblox vendor docs; not fetched |

### G2.11 Security

| # | Item | CodeDen role | Verification | Anchor / what is known |
|---|---|---|---|---|
| 36 | Server authority, remote validation, client trust boundaries, anti-exploit | external | pending | Roblox security docs; not fetched |
| 37 | DataStore hygiene | external | pending | Roblox docs; not fetched |
| 38 | Secret handling for Open Cloud keys | external | verified (key hygiene) | API-keys page: keys are passwords, keep them out of source and public channels, use a secrets manager and the in-place Secrets Store |
| 39 | Moderation | external | pending | Roblox docs; not fetched |

## Rojo/Luau detection (this slice)

`apps/runner/src/roblox/detect.ts` probes a project folder and the runner's machine,
read-only, and returns a `RobloxToolchainReport`
(`packages/contracts/src/roblox-toolchain.ts`). It installs nothing and signs in to
nothing.

| State | Meaning |
|---|---|
| `rojo-luau-ready` | Rojo and a Luau CLI (`luau` or `luau-analyze`) are on PATH |
| `rojo-only` | Rojo is on PATH, no Luau CLI |
| `luau-only` | A Luau CLI is on PATH, Rojo is not |
| `project-only` | Roblox/Rojo project files found, neither tool on PATH |
| `nothing-detected` | No project files and neither tool |

Project markers: `default.project.json` and any `*.project.json`, place files
(`*.rbxl`, `*.rbxlx`), `sourcemap.json`, `.luaurc`, `wally.toml`, `rokit.toml`,
`aftman.toml`, `stylua.toml`/`.stylua.toml`, `selene.toml`. Tools looked up on PATH:
Rojo, `luau`, `luau-analyze`, `luau-lsp`, StyLua, Selene, Rokit, Aftman, Lune. Editor
tooling is reported but does not change the state. The Studio MCP launcher is checked
read-only at its documented path (`%LOCALAPPDATA%\Roblox\mcp.bat` on Windows, the
`StudioMCP` binary on macOS).

The report is cached per folder for a minute; a refresh probes again. Tests:
`apps/runner/test/roblox-detect.test.ts` and
`packages/contracts/test/roblox-toolchain.test.ts`.

## Verified vendor anchors

| Anchor | Kind | Verified | Notes |
|---|---|---|---|
| create.roblox.com/docs/studio/mcp | Primary doc | 2026-12-18 | Built-in Studio MCP server, tool list, setup, multi-instance, trust warning |
| create.roblox.com/docs/studio/mcp-open-cloud | Primary doc | 2026-12-18 | `open_cloud_invoke`, per-game permissions, access levels, upload folders, unavailable scopes |
| create.roblox.com/docs/cloud | Primary doc | 2026-12-18 | Open Cloud reference: auth, webhooks, OpenAPI, `HttpService` subset |
| create.roblox.com/docs/cloud/auth/api-keys | Primary doc | 2026-12-18 | Key creation, scopes, CIDR, expiry, 60-day auto-expiry, best practices, introspection |
| `Roblox/creator-docs` | Docs source repo | 2026-12-18 | Public; the prose is CC-BY-4.0, the code samples MIT. The Studio MCP pages link their source here |
| `Roblox/studio-rust-mcp-server` | Reference implementation | 2026-12-18 | Public archive since 2026-04-03, MIT; superseded by the built-in server |
| `luau-lang/luau` | Language | 2026-12-18 | Public, MIT; ships `luau` and `luau-analyze` |
| `rojo-rbx/rojo` | Tool | 2026-12-19 | Public, MPL-2.0 |
| `JohnnyMorganz/luau-lsp`, `JohnnyMorganz/StyLua`, `Kampfkarren/selene` | Editor tooling | 2026-12-19 | Public; MIT, MPL-2.0, MPL-2.0 |

The Roblox documentation pages are the primary source; `Roblox/creator-docs`
is the same content's source of truth, so a claim can always be checked
against the repo when a rendered page is ambiguous.

## The box check (2026-12-18, read-only)

No installs, no downloads, no sign-in.

| Check | Result |
|---|---|
| `rojo` on PATH | not found |
| `luau`, `luau-analyze`, `luau-lsp` on PATH | not found |
| `selene`, `stylua` on PATH | not found |
| `aftman`, `rokit`, `lune` on PATH | not found |
| `%LOCALAPPDATA%\Roblox` (Studio install and `mcp.bat`) | absent |
| `%PROGRAMFILES%\Roblox` | absent |

Consequence: the Studio MCP server and Rojo sync cannot be exercised on this
box until the owner installs Studio and the toolchain. Nothing in this slice
installs them.

## Boundaries

- No installs and no downloads in this slice.
- No account automation: no sign-in, no API-key creation, no group or
  marketplace actions, no Robux or product changes.
- Open Cloud keys never go into the repository. In-game secrets belong in the
  Roblox Secrets Store; keys for automation belong in the environment or a
  secrets manager.
- A Studio MCP client can read and modify any place the connected account can
  open. Connect only clients you trust, and keep the Open Cloud permission
  level at the minimum the task needs.

## Unverified register

| Row | Status | Reason | How to settle it |
|---|---|---|---|
| 2, 3, 5, 23-39 | pending | Not checked yet in this slice | Fetch each primary doc and record the anchor, or exercise it on a box with Studio installed |
| Studio MCP live behaviour | unverified | Studio is not installed on this box | Owner installs Studio; then enable the MCP server and verify with `list_roblox_studios` |
| DevEx rates and eligibility | unverified | Vendor page not fetched; values change | Fetch the DevEx page and pin it with a date |
