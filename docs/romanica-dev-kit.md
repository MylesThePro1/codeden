# Romanica dev kit for CodeDen

A practical kit for developing the Romanica network in CodeDen: per-repo project
configs, the MCP presets for the automation layer, a session recipe per task type, and
the resource rules for this machine. Everything here is docs and example configs; no
CodeDen behaviour changes.

It builds on [the Minecraft toolchain](minecraft-toolchain.md) (the contract for the
Paper/Purpur/Velocity stack, plugins, PayNow and Mineflayer) and
[the web toolchain](web-toolchain.md) (the MCP registration rail, Wrangler and
Cloudflare). Read those for the detail behind a rule here.

Copy-paste files live in [`docs/examples/romanica/`](examples/romanica/README.md).

## What this covers

The owner's stack, as requested: `RomanicaPlugin`, `RomanicaClient`, `RomanicaLauncher`,
`romanica-backend`, `romanica-frontend`, `romanica-resourcepack` and `RomanicaClient`.
`RomanicaClient` is listed twice in the request; it is one repository (a Fabric client
mod), covered once.

| Repo | Stack | CodeDen support here |
|---|---|---|
| `RomanicaPlugin` | Paper/Purpur plugin monorepo, Gradle, Java 25 | Gradle checks, Minecraft smoke check |
| `RomanicaClient` | Fabric client mod, Gradle/Loom, Java 25 | Gradle checks (no server smoke check: client mods aren't dedicated servers) |
| `RomanicaLauncher` | Electron/Tauri launcher (Helios-based), Node | Node setup, dev server, build checks |
| `romanica-backend` | Cloudflare Workers, Wrangler | Node setup, dev server on 8787, dry-run deploy |
| `romanica-frontend` | Cloudflare Workers frontend, Wrangler | Node setup, dev server, build checks |
| `romanica-resourcepack` | Resource pack (JSON/assets) | Python validator check |

**The machine:** 6 logical cores and 12 GB RAM (owner-supplied). Every limit below is
derived from that, and the ones that are guidance rather than a verified product fact are
marked.

## 1. Per-repo `.codeden/project.json`

Each repo gets its own file at its root: `.codeden/project.json`. Only the keys below
matter here (the full format is in [Getting started](getting-started.md#optional-codedenprojectjson)
and `packages/contracts/src/project-config.ts`):

| Key | Effect |
|---|---|
| `setup` | Commands run in order in every new worktree (install, wrapper warm-up, venv). |
| `checks` | Commands (or smoke/game checks) that must pass; a session can keep going until they do. They run **in order**, so build before booting the smoke server. |
| `devServer` | `{ command, port, cwd }` for local app servers; not for Minecraft servers. |
| `maxConcurrentBuilds` | How many of this project's checks run at once across its sessions (1-20, default 1). |
| `gradleBuildCache` | Opt into Gradle's build cache for checks and setup. |
| `cleanup` | Ignored files a removed worktree may delete (e.g. `run/**`). |

`eula: true` in a Minecraft check is the **owner's acceptance of the Mojang EULA**,
recorded in version control. JSON has no comments, so it is explained here and in the
examples README; without it the check refuses before launching anything. Never edit a
server folder's `eula.txt` as a substitute: CodeDen writes one only inside its isolated
run dir.

### RomanicaPlugin (Paper/Purpur plugin)

[`docs/examples/romanica/RomanicaPlugin/project.json`](examples/romanica/RomanicaPlugin/project.json)

```json
{
  "setup": ["./gradlew --version"],
  "checks": [
    { "command": "./gradlew build --no-daemon", "timeoutSec": 1800 },
    { "command": "./gradlew test --no-daemon", "timeoutSec": 1200 },
    {
      "minecraft": {
        "preset": "paper",
        "jar": "server/paper.jar",
        "eula": true,
        "heapMb": 2048,
        "plugins": ["build/libs/RomanicaPlugin-1.0.0.jar"],
        "expectLog": ["Enabling RomanicaPlugin"],
        "forbidLog": [
          "Error occurred while enabling RomanicaPlugin",
          "Could not load 'plugins\\RomanicaPlugin"
        ],
        "commands": ["plugins"],
        "stopTimeoutSec": 60
      },
      "timeoutSec": 900
    }
  ],
  "maxConcurrentBuilds": 1,
  "gradleBuildCache": true,
  "cleanup": { "disposable": ["run/**"] }
}
```

- `./gradlew` is resolved to `.\gradlew.bat` on Windows by CodeDen's check runner, with a
  fast JDK gate: a declared Java 25 build refuses to start on an older `java` instead of
  failing inside Gradle.
- `eula: true` is the owner's acceptance of the Mojang EULA, recorded here in version
  control (JSON has no comments, so this is the note). Without it the smoke check refuses
  before launching anything.
- Replace `RomanicaPlugin`, the jar name and `server/paper.jar` with the real
  `paper-plugin.yml` name, the built jar and the server jar you downloaded (Paper/Purpur
  jars are never downloaded by CodeDen). The smoke check names the missing piece when one
  is absent.
- `--no-daemon` keeps no Gradle daemon holding RAM in a worktree; `gradleBuildCache`
  shares compiled output between checks.
- `maxConcurrentBuilds: 1` because the smoke server holds a 2 GB heap next to Gradle and
  its test workers. Drop the smoke check and 2 is fine.

### RomanicaClient (Fabric client mod)

[`docs/examples/romanica/RomanicaClient/project.json`](examples/romanica/RomanicaClient/project.json)

```json
{
  "setup": ["./gradlew --version"],
  "checks": [
    { "command": "./gradlew build --no-daemon", "timeoutSec": 1800 },
    { "command": "./gradlew runGametest --no-daemon", "timeoutSec": 1200 }
  ],
  "maxConcurrentBuilds": 1,
  "gradleBuildCache": true
}
```

- No `minecraft` smoke check: it boots dedicated servers only, and a client mod is not
  one (a `client` preset is refused before launch).
- `runGametest` is Loom's gametest task in current setups, but the exact task name
  depends on the Loom version: run `./gradlew tasks` once and pin what your repo
  actually has (**unverified** here). A gametest that needs a display may not run
  headless on this box; keep `./gradlew build` as the gate and the gametest as an extra.
- Fabric's example mod currently targets Minecraft 26.4 and Java 25; check the repo's
  `gradle.properties` for its own versions.

### RomanicaLauncher (Electron/Tauri)

[`docs/examples/romanica/RomanicaLauncher/project.json`](examples/romanica/RomanicaLauncher/project.json)

```json
{
  "setup": ["npm ci"],
  "devServer": { "command": "npm run dev", "port": 5173 },
  "checks": [
    "npm run lint",
    "npm run typecheck",
    { "command": "npm test -- --run", "timeoutSec": 900 },
    { "command": "npm run build", "timeoutSec": 900 }
  ],
  "maxConcurrentBuilds": 2
}
```

- Keep the lockfile's manager: `npm ci` with `package-lock.json`, or
  `pnpm install --frozen-lockfile` with `pnpm-lock.yaml`.
- The script names and the dev-server port are placeholders from a typical Vite/Electron
  setup; read them from `package.json` and `vite.config.*` (**unverified** per repo).
- Never put a watch-mode test in `checks`: use the CI form (`--run` for Vitest, or a
  `test:ci` script) so the check exits.
- `maxConcurrentBuilds: 2`: lint/typecheck/test parallelise well; set it to 1 when you
  run the Electron packaging build.

### romanica-backend (Cloudflare Workers)

[`docs/examples/romanica/romanica-backend/project.json`](examples/romanica/romanica-backend/project.json)

```json
{
  "setup": ["pnpm install --frozen-lockfile"],
  "devServer": { "command": "pnpm dev", "port": 8787 },
  "checks": [
    "pnpm typecheck",
    "pnpm lint",
    { "command": "pnpm test", "timeoutSec": 900 },
    {
      "command": "pnpm exec wrangler deploy --dry-run --outdir .wrangler/dry-run",
      "timeoutSec": 600
    }
  ],
  "maxConcurrentBuilds": 2
}
```

- `wrangler dev` listens on **8787** by default (Cloudflare's Wrangler docs); `pnpm dev`
  must be that script.
- `wrangler deploy --dry-run` bundles and checks the Worker without deploying it
  (Cloudflare documents the flag); it catches a bad `wrangler.jsonc` before a PR.
- Secrets are Worker secrets (`wrangler secret put`), never `vars` in the config, and
  never in this file.

### romanica-frontend (Cloudflare Workers frontend)

[`docs/examples/romanica/romanica-frontend/project.json`](examples/romanica/romanica-frontend/project.json)

```json
{
  "setup": ["pnpm install --frozen-lockfile"],
  "devServer": { "command": "pnpm dev", "port": 5173 },
  "checks": [
    "pnpm typecheck",
    "pnpm lint",
    { "command": "pnpm test", "timeoutSec": 900 },
    { "command": "pnpm build", "timeoutSec": 900 }
  ],
  "maxConcurrentBuilds": 2
}
```

- 5173 is Vite's default; change it to what the repo's dev script prints.
- The frontend holds no secrets: it calls the backend. Keep it that way in the checks
  too (no `.env` reads in tests).
- Add an `appTest` if you want a browser smoke test of a page: it runs against
  `devServer` in the session's browser (see [Web toolchain](web-toolchain.md)).

### romanica-resourcepack

[`docs/examples/romanica/romanica-resourcepack/project.json`](examples/romanica/romanica-resourcepack/project.json)
and the validator it calls,
[`validate_pack.py`](examples/romanica/romanica-resourcepack/validate_pack.py).

```json
{
  "setup": ["python -m venv .venv"],
  "checks": [
    { "command": ".venv/Scripts/python tools/validate_pack.py", "timeoutSec": 300 }
  ],
  "maxConcurrentBuilds": 1
}
```

- Copy `validate_pack.py` to the repo's `tools/` and run it from the repo root. It is
  standard library only, so the venv needs no packages; on Linux/macOS use
  `.venv/bin/python`. Drop the venv entirely if you don't pin a Python version.
- It checks `pack.mcmeta`, JSON validity, lowercase asset paths and that model
  textures in your own namespaces exist. The pack format is version-specific: 26.3
  resource packs are **97.x** and 1.21.9+ clients read `min_format`/`max_format`
  ([Minecraft toolchain](minecraft-toolchain.md#9-resource-packs) has the verified
  table). Pass it as the second argument to pin it: `validate_pack.py . 97`.
- If you validate with Node instead, the same check is `pnpm validate`.

### Optional `game` check

`game` checks run a real game engine headless: Godot, Unity, Unreal or Blender
(`packages/contracts/src/game-toolchain.ts`). **There is no Minecraft engine**, so the
Paper server is a `minecraft` check, never a `game` one. If `romanica-resourcepack`
renders 3D item models or the pack icon with Blender, this is the one place a game check
fits:

```json
{
  "game": {
    "engine": "blender",
    "action": "python",
    "script": "tools/render_pack_icon.py",
    "args": ["--out", "pack.png"]
  },
  "timeoutSec": 600
}
```

It is refused with a named reason when Blender isn't on PATH, and on this box it competes
with a running server for CPU: keep it out of the default check list unless you actually
render assets. Skip it entirely if you don't use Blender.

## 2. MCP presets

CodeDen has **one registration shape** for MCP servers (`mcpServers` entries in
`packages/contracts/src/agent-config.ts`, detailed in
[Web toolchain §9](web-toolchain.md#9-the-mcp-preset-rail)):

```jsonc
// local stdio
{ "type": "stdio", "command": "node", "args": ["tools/mcp/x/dist/index.js"],
  "env": { "API_KEY": "${env:API_KEY}" } }
// remote HTTP
{ "type": "http", "url": "https://example.com/mcp",
  "headers": { "Authorization": "Bearer ${env:MCP_TOKEN}" },
  "bearerTokenEnvVar": "MCP_TOKEN" }
```

A preset is just values in that shape. Secrets always go in `env` (stdio) or
`headers`/`bearerTokenEnvVar` (HTTP), never in `command` or `args`: arguments end up in
process listings and in the saved config file. Never commit a literal key.

The four presets are in [`docs/examples/romanica/mcp/`](examples/romanica/mcp/README.md):

| Preset | Registration | What it is for |
|---|---|---|
| **Ashlar** (live Paper) | local stdio, `MC_PLUGIN_URL` + `MC_PLUGIN_TOKEN` | Live server control: survey, render, build, inspect, snapshot/restore and console commands. |
| **Pterodactyl wrapper** | local stdio, `PTERO_URL` + `PTERO_CLIENT_KEY` + `PTERO_SERVER` | The deploy loop: power, console, files and backups over the Client API. |
| **PayNow wrapper** | local stdio, `PAYNOW_API_KEY` + `PAYNOW_STORE_ID` | Store operations: products, coupons, orders, subscriptions, gift cards, revenue summary. |
| **Mineflayer testbench** | local stdio, `MINEFLAYER_TESTBENCH_URL` + `MC_*` | Bot-driven gameplay tests against your own server. |

Ashlar also runs as a remote HTTP adapter (its Node server can speak HTTP instead of
stdio); the HTTP form is the same shape:

```json
{
  "mcpServers": {
    "ashlar": {
      "type": "http",
      "url": "http://127.0.0.1:8765/mcp",
      "headers": { "Authorization": "Bearer ${env:ASHLAR_MCP_TOKEN}" },
      "bearerTokenEnvVar": "ASHLAR_MCP_TOKEN"
    }
  }
}
```

Notes:

- `${env:VAR}` is the placeholder convention in this kit. **Client expansion differs**:
  Claude Code expands `${VAR}` in `.mcp.json` env values (verified in this repo's web
  toolchain doc), OpenCode uses `{env:VAR}`, and Codex reads `bearerTokenEnvVar` for HTTP
  and takes stdio env values as written. Use your client's syntax with the same variable
  names - the rule that never changes is "a reference, not a literal key".
- Where it lands: Claude's user/local `~/.claude.json` or project `.mcp.json`, Codex's
  `~/.codex/config.toml` (see the web toolchain's table). Every save shows a diff and
  keeps a backup.
- Ashlar's plugin token, the panel key (`ptlc_`) and the PayNow key are passwords:
  shell env or CodeDen's secret storage only, rotate if leaked.
- Mineflayer is an older client than the 26.3/26.4 server: the server needs
  ViaVersion + ViaBackwards for it (26.2-26.4 support is in open, unmerged PRs at check
  time). Bots run on the dev/CI machine, never on the panel container, and only against
  your own server.

## 3. Session recipes

One recipe per task type. The work key is the session's `<kind>:<id>` identifier
(`packages/contracts/src/work.ts`): same key or overlapping scope means the session
queue warns about duplicate work instead of starting it twice. Skills are the project
skill templates from the Minecraft toolchain (a `SKILL.md` in `.claude/skills/<name>/`
or `.agents/skills/<name>/`).

| Task | Skills | Work key | Checks before a PR |
|---|---|---|---|
| Store GUI fix | `paynow`, `plugin-dev`, `test` | `store-gui:checkout-delivery` | Gradle build + smoke check; test-environment purchase reaches the webhook and grants exactly once; Mineflayer store row passes |
| Enchant dev | `enchant-dev`, `plugin-dev`, `test` | `enchant:<enchant-id>` | Gradle build + unit tests for the level curve/EV; smoke check enables with the enchant; Mineflayer asserts the effect and the grant |
| Season reset | `season-reset`, `deploy`, `troubleshoot` | `season:reset-<season-id>` | Backup first; archive dry run on staging; reset-vault preview diff; smoke boot; post-reset `/season` and carry-over rows; rollback rehearsed |
| Pack validation | `test`, `troubleshoot` | `pack:validate-<mc-version>` | Validator passes; format matches the client family (26.3 = 97.x, min/max format for 1.21.9+); lowercase paths; forced-pack smoke; Mineflayer accepts the pack |
| Marketing | `marketing` | `marketing:<channel>-<date>` | Every number checked against a primary source or removed; sitemap/RSS/200 checks; no secrets, no raw server IP, no Discord invite in the repo |

How to use a row:

1. Start the session in the repo the work belongs to (the plugin for a store GUI fix,
   the resource pack for validation, `romanica-frontend`/`romanica-backend` for store
   and web marketing).
2. Type the work key in the New session view's **⋯ → Work key** and name the skill in
   the first message, e.g. "Use the `paynow` and `test` skills: fix the store GUI
   checkout → delivery path."
3. Turn on **Checks: Keep going until checks pass** (round cap 3 by default) so a
   failing check comes back as a turn instead of a red card you have to restart.
4. Before the PR, run the row's checks plus `./gradlew build`/`pnpm build` for the repo,
   and attach the smoke log (`run/minecraft-smoke-*/codeden-minecraft-smoke.log`) as
   evidence.

Task-specific notes:

- **Store GUI fix**: the debug happens in `RomanicaPlugin`; the delivery webhook is
  `romanica-backend` (`/api/webhooks/paynow`). Verify the order timeline in the PayNow
  dashboard and use the test environment, not a live purchase. A grant that fires twice
  is a failure: deduplicate by order id.
- **Enchant dev**: one enchant is one class with a level curve and config; test the
  boundaries (level 1, max level, max+1 refused) and the EV math, not just "no crash".
- **Season reset**: never delete without an archive. Rehearse the reset on a staging
  copy, confirm the carry-over list with the owner, and keep the rollback restore ready.
  This is a deploy-window task: one session, `maxConcurrentBuilds` 1, no parallel builds.
- **Pack validation**: the pack format must match the oldest client you support;
  a 26.3 client on a pack with an older format may still load it, but the reverse
  breaks. Check case on a case-sensitive filesystem view (the validator does).
- **Marketing**: the repo is public-facing. No server IPs, no Discord invites, no
  tokens; link `play.romanica.net` only. Pull prices and fees from PayNow's site at
  writing time, and mark anything you couldn't check as unverified instead of inventing
  it.

## 4. Resource rules for this box

6 logical cores, 12 GB RAM. The rule that does not change: **RAM, not CPU, limits how
many Minecraft servers fit** - at most **2 backends + 1 proxy** on 12 GB.

### Paper/Purpur backend JVM flags

Exact line (also in
[`docs/examples/romanica/server/paper-backend-flags.txt`](examples/romanica/server/paper-backend-flags.txt)),
for a 5.5 GB allocation:

```bash
java -Xms4900M -Xmx4900M \
  -XX:ActiveProcessorCount=6 -XX:ParallelGCThreads=3 -XX:ConcGCThreads=1 \
  -XX:+AlwaysPreTouch -XX:+DisableExplicitGC -XX:+PerfDisableSharedMem \
  -XX:+UnlockExperimentalVMOptions -XX:+UseG1GC -XX:G1HeapRegionSize=8M \
  -XX:G1MaxNewSizePercent=40 -XX:G1MixedGCCountTarget=4 \
  -XX:G1MixedGCLiveThresholdPercent=90 -XX:G1NewSizePercent=30 \
  -XX:G1RSetUpdatingPauseTimePercent=5 -XX:G1ReservePercent=20 \
  -XX:InitiatingHeapOccupancyPercent=15 -XX:MaxTenuringThreshold=1 \
  -XX:SurvivorRatio=32 -XX:+UseCompactObjectHeaders \
  -Dusing.aikars.flags=https://mcflags.emc.gs -Daikars.new.flags=true \
  -jar paper.jar --nogui
```

- `ActiveProcessorCount=6`: the JVM may not see the panel's CPU cap (a soft cap, not always
  a cgroup quota), so the box's logical cores are passed explicitly.
- `ParallelGCThreads=3`, `ConcGCThreads=1`: half the JVM's ergonomic values (6 and 1-2),
  so Netty, async chunk work and plugins keep CPU during young collections.
- **No `UseLargePages`**: huge pages are host-level and often fail or waste memory in a
  container.
- `-Xms` = `-Xmx`, about 90% of the allocation: the panel OOM-kills at the cap, and the
  rest is metaspace, code cache, stacks and Netty.
- `UseCompactObjectHeaders` needs Java 24+; Paper 26.x runs on Java 25, so it is fine.
  On an older JDK, drop it.

Proxy, 1 GB allocation
([`velocity-proxy-flags.txt`](examples/romanica/server/velocity-proxy-flags.txt)):

```bash
java -Xms768M -Xmx768M -XX:ActiveProcessorCount=2 -XX:+UseG1GC \
  -XX:G1HeapRegionSize=4M -XX:+UnlockExperimentalVMOptions \
  -XX:+ParallelRefProcEnabled -XX:+AlwaysPreTouch -XX:MaxInlineLevel=15 \
  -jar velocity.jar
```

If a backend container is given only 4 of the 6 cores, its `ActiveProcessorCount` is 4,
not 6: the flag follows the container's share. The total profile doesn't change.

### The 12 GB split

| Split | Allocations | Heaps (`-Xmx`) | Leaves for CodeDen |
|---|---|---|---|
| Proxy + 2 backends | 1G + 2 × 5.5G | 768M + 2 × 4900M | ~0: the box is full; run CodeDen elsewhere or drop a backend |
| Proxy + 1 backend | 1G + 5.5G | 768M + 4900M | ~5.5G |
| Backend only | 5.5G | 4900M | ~6.5G |
| No server | - | - | 12G for CodeDen and builds |

### CodeDen-side limits

`maxConcurrentBuilds` per project (this kit's examples):

| Project | Value | Why |
|---|---|---|
| `RomanicaPlugin` | 1 | Gradle plus a 2 GB smoke server |
| `RomanicaClient` | 1 | Loom/Gradle is the heaviest build here |
| `RomanicaLauncher` | 2 | Node checks are light; 1 while packaging Electron |
| `romanica-backend` | 2 | Wrangler bundling is light |
| `romanica-frontend` | 2 | Vite build is light |
| `romanica-resourcepack` | 1 | Trivial, but there is nothing to parallelise |

Machine-wide, in **Settings → Limits**:

- **Build lanes** (`limits.buildLanes`, `auto` by default): Automatic follows the core
  count (one build per core but one, so ~5 on 6 cores) and free memory. With a
  Minecraft server running on this box, set it to **2**; with no server, leave
  `auto`.
- **Active sessions** (`limits.maxActiveSessions`, default 4): this is the session cap.
  Guidance for this box:

| Running locally | Build lanes | Max active sessions |
|---|---|---|
| Nothing (CodeDen + browser only) | auto (5) | **14** |
| Proxy + 1 backend, or a deploy/season-reset window | 2 | **10-12** |
| Proxy + 2 backends | 1 | **8-10** |
| Mostly read-only/triage sessions, no builds | auto | **14** |

The 10-14 range is the owner's target and fits the budget only when most sessions are
light: every session is an agent process (assume roughly 0.4-1 GB each - measure it), and
active builds are what actually eat the box. The table is guidance derived from the
memory split, not a measured benchmark - check Task Manager's commit and the CodeDen
build queue before raising it. A session beyond the cap waits in the queue; the
orchestrator and project managers don't count, so the control layer never locks out.

## 5. Verification status

Checked against primary sources where possible. "Latest" moves: re-check before pinning.

| Claim | Status | Source |
|---|---|---|
| 6 logical cores / 12 GB | owner-supplied | The owner's session request |
| Java 25 for Paper 26.1+/Purpur 26.x/Velocity 4.4 | verified | docs.papermc.io (see the Minecraft toolchain's version table) |
| `./gradlew` resolves to `.\gradlew.bat` on Windows, with a JDK gate | verified | This repo, `docs/minecraft-toolchain.md` §14 |
| Minecraft smoke check keys (`preset`, `jar`, `eula`, `plugins`, `expectLog`, `forbidLog`, `heapMb`, `commands`, `stopTimeoutSec`) | verified | `packages/contracts/src/project-config.ts` |
| `eula: true` is required to launch; a client preset is refused | verified | `packages/contracts/src/project-config.ts` |
| `maxConcurrentBuilds` 1-20, default 1; `maxActiveSessions` default 4, max 100; `buildLanes` auto | verified | `packages/contracts/src/project-config.ts`, `packages/contracts/src/settings.ts` |
| Game check engines are Godot/Unity/Unreal/Blender only | verified | `packages/contracts/src/game-toolchain.ts` |
| MCP shape (`stdio` command/args/env; `http`/`sse` url/headers/bearerTokenEnvVar) | verified | `packages/contracts/src/agent-config.ts`, `docs/web-toolchain.md` §9 |
| Claude Code expands `${VAR}` in MCP env values | verified in this repo | `docs/web-toolchain.md` §9 |
| `${env:VAR}` as a literal expansion syntax | **unverified** | It is a placeholder convention (PowerShell and OpenCode both use variants); use each client's documented syntax |
| `wrangler dev` default port 8787 | verified | developers.cloudflare.com Wrangler commands |
| `wrangler deploy --dry-run` | verified | developers.cloudflare.com Wrangler commands |
| Paper/Purpur JVM flags and thread ergonomics | verified | docs.papermc.io (Aikar's flags), Oracle Java 25 G1 guide and `java` man page |
| At most 2 backends + 1 proxy on 12 GB | derived from the allocation table | RAM arithmetic, not a benchmark |
| `runGametest` task name | **unverified** | Loom version-dependent; check `./gradlew tasks` |
| Repo scripts (`pnpm dev`, `npm test`, jar names, plugin name, ports) | **unverified** | Placeholders; read each repo's `package.json`/`paper-plugin.yml` |
| Mineflayer 4.39.1 supports 1.8-26.1; 26.2-26.4 in open PRs | verified | PrismarineJS/mineflayer (see the Minecraft toolchain) |
| Ashlar: Paper 26.2/26.3, Java 25, no Folia/Bedrock/1.21 | verified | CogFlux/ashlar README |
| Pterodactyl: `ptlc_` client key, 256 requests/min, WebSocket console | verified | Pterodactyl panel source and API docs |
| PayNow: 2.5-3.5% platform fee by plan + method fee; 120+ methods | verified | paynow.gg pricing |
| Session memory estimates (0.4-1 GB each) | **assumption** | Budget arithmetic; measure before relying on it |

Deliberately not included: server IPs, Discord invites, tokens or keys. The public game
address is `play.romanica.net`; everything else is a placeholder.
