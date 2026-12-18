# Minecraft server toolchain

How CodeDen works with a Minecraft Java-edition server/plugin stack: Paper or Purpur
(optionally Folia for regionised ticking), Velocity as a proxy, Bedrock through Geyser +
Floodgate, and a Gradle plugin project that talks to the Paper API (and NMS through
paperweight).

This document is the contract. It says what CodeDen supports itself, what it only guides
you through, what is planned, and what it cannot do yet and why. Numbers are pinned to a
date because Minecraft's versioning now moves quickly: treat every version as "check the
primary source before you copy it".

**Verified on 2026-12-16** against the sources named in each row. Anything the brief
supplied that could not be checked is marked **unverified** and is not presented as fact.

## The matrix

Status values:

- **supported** - CodeDen does it in this slice, or the repository now ships the code to.
- **external** - the tool or service does it; CodeDen documents the workflow and gets out
  of the way. Not a CodeDen feature.
- **planned** - designed, not in this slice.
- **unavailable** - blocked; the blocker is named.

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 1 | JDK detection (`java -version`) | **supported** | Bounded probe of the `java` on PATH, parsed major version, cached per project folder. Reports `gradle-jdk25`, `gradle-other-jdk` or `unavailable`. |
| 2 | Gradle wrapper plugin projects | **supported** | Detects `gradlew`/`gradlew.bat` + `gradle/wrapper/gradle-wrapper.properties`; checks `./gradlew build`/`test` resolve to the right wrapper and JDK before running. |
| 3 | Paper API as `compileOnly` | **external** | Documented Gradle setup (`io.papermc.paper:paper-api`, `compileOnly`). The dependency download is Gradle's job, never CodeDen's. |
| 4 | Shadow-bundled plugin jar | **external** | Documented `com.gradleup.shadow` setup and relocation advice; Gradle does the build. |
| 5 | `plugin.yml` / `paper-plugin.yml` | **supported** (parsed) | CodeDen reads `api-version`, `depend`/`softdepend` for detection and load-order guidance. It does not generate plugins. |
| 6 | paperweight dev bundle (NMS) | **external** | Documented `io.papermc.paperweight.userdev` setup. CodeDen never downloads a dev bundle or a server jar. |
| 7 | Fixed 7-plugin stack (LuckPerms, Vault, ViaVersion, Geyser-Spigot, Floodgate-Spigot, WorldGuard, WorldEdit) | **external** | Download and config are yours; this document gives the load order and config guidance. CodeDen does not vendor plugins. |
| 8 | Custom systems (anti-cheat, protection/rollback, economy, chat, moderation, GUIs, player data, commands, particles) | **external** (project code) | Documented code patterns for agents to scaffold in *your* project. CodeDen never bundles plugin code. |
| 9 | Server config hierarchy | **external** | Documented file order and precedence; the Minecraft smoke check can boot a server you point it at. |
| 10 | JVM flags (G1GC) | **external** | Documented Aikar-style G1 set, verified against Paper's page. CodeDen does not start production servers. |
| 11 | spark profiling | **external** | Documented workflow (`/spark profiler start --timeout 600`, report URL). |
| 12 | Docker/compose deploy | **external** | Documented template; deployment is a user-run command through approval. Docker absent on this machine at check time. |
| 13 | GitHub Actions deploy | **external** | Documented workflow template with a self-hosted-runner note. CodeDen does not deploy. |
| 14 | Resource packs | **external** | Verified pack-format table, the lowercase rule, and the server-forced pack guidance. |
| 15 | Security (forwarding secret, Floodgate auth, firewall) | **external** | Documented; secrets belong in env/secret storage, never the repository. |
| 16 | Boot a server for smoke tests | **supported** (existing, #104) | `{ "minecraft": { "jar": "...", "eula": true } }` checks in `.codeden/project.json`, isolated run dir, offline loopback, killed tree. This slice does not launch servers on the dev box. |
| 17 | Settings surface for the toolchain | **supported** | Settings → Minecraft toolchain: detected JDK, Gradle wrapper, plugin.yml, server-dir markers, Docker; guidance only, no install buttons. |
| 18 | Installing a JDK or Gradle | **external** | CodeDen shows what is missing and links to guidance; it never installs a JDK. |
| 19 | Downloading Paper/Purpur jars | **external** | Never by CodeDen. You download from papermc.io/purpurmc.org; CodeDen only uses a jar you pointed it at. |
| 20 | Live server launches during agent work | **unavailable in this slice** | Blocked by the saturated machine and the brief: no server launches or jar downloads here. The #104 smoke check remains the supported path when an owner opts in with `eula: true`. |
| 21 | Folia region-aware plugin patterns | **external** | Documented; `folia-supported: true` plus region/entity schedulers, verified against Paper's Folia page. |
| 22 | Velocity proxy variant | **external** | Documented; modern forwarding, secret handling, which plugins go on the proxy. |
| 23 | Minecraft version pins | **external** | Verified table below with a date; CodeDen does not pin versions for you. |
| 24 | Pterodactyl/Birdflop panel hosting | **external** | Documented: RAM hard cap, soft CPU cap, `-Xmx` ≈ 90% of allocation, no large pages, full-snapshot backups. CodeDen does not touch the panel. |
| 25 | Pterodactyl Client API automation | **external** (guidance/templates) | Documented deploy cycle with the Client API (`ptlc_`), secrets only from env/secret storage, rate limit respected. No bundled service, no panel access in this slice. |
| 26 | Pterodactyl Application API | **external**, admin-only | Mentioned, not used by default: `ptla_` keys are account-wide admin credentials. |
| 27 | SQLite game database | **external** (recommended default) | The plugin owns its SQLite file; the panel does not manage it. |
| 28 | MySQL/MariaDB game database | **external** | The panel's database feature (and the panel itself) supports MySQL/MariaDB only. |
| 29 | PostgreSQL game database | **external** | Only when you run PostgreSQL yourself outside the panel; not a panel-managed database. |
| 30 | Mineflayer autonomous testing | **external** (project artifacts) | Documented harness templates and test matrix. Bots run on the dev/CI machine, never on the panel container, and only against the owner's own server. |
| 31 | MineflayerTestbench HTTP wrapper | **external tool** | `se-fbk/MineflayerTestbench` exists as a third-party project; CodeDen documents the option, does not bundle it. |
| 32 | Mineflayer ↔ server version gap | **external** | Mineflayer supports up to 26.1; a 26.3/26.4 server needs ViaVersion + ViaBackwards for the older bot client (verified below). |
| 33 | PayNow.gg monetization | **external** | Documented: plugin presence detection only. Delivery commands, Management API pattern, test environment and a placeholder catalog template. CodeDen never creates the account, stores keys or calls the API. |
| 34 | Prison game systems (PrisonCore, Pickaxe, Gangs, PvP, BlackMarket, Legal, Events, Seasons) | **external** (project code) | Documented architecture patterns and schemas for agents to scaffold in the owner's plugin; CodeDen ships no prison plugin. |
| 35 | Community and marketing operations | **external**, manual | Docs-only appendix (Discord, voting, content angles, season timeline). CodeDen detects nothing here. |
| 36 | Romanica reference profile | **external** (docs) | The owner's 6-repo stack as a worked profile: generic builds per repo type when a project is opened, docs only here. No private address, invite or credential in the repository. |
| 37 | Automation layer (Ashlar, Pterodactyl/PayNow MCP wrappers, skills) | **external** | MCP servers the owner installs or writes, registered through CodeDen's existing MCP rails. CodeDen bundles none of the code and hosts no credentials. |

## Verified versions (2026-12-16)

Checked against primary sources. "Latest" moves: re-check before copying into a build.

| Thing | Verified value | Source |
|---|---|---|
| Java for Paper 26.1+ | **Java 25** (1.20–1.21.11: Java 21) | docs.papermc.io/paper/getting-started |
| Paper API version | `io.papermc.paper:paper-api:26.3.build.+`; valid `api-version` in plugin.yml is **1.13–26.3** | docs.papermc.io project setup + plugin.yml |
| Paper release line | tags `26.3`, `26.2`, `26.1.2` | PaperMC/Paper repo tags |
| Purpur | `26.4` latest build **2666**; `26.3` latest build **2662** (the site's `metadata.current` still says `26.3`) | api.purpurmc.org/v2/purpur |
| Velocity | **v4.4.1** release (docs example shows `4.4.1-SNAPSHOT`); requires **Java 25** | GitHub release + docs.papermc.io/velocity |
| ViaVersion | **5.13.2** (latest release) | ViaVersion/ViaVersion GitHub release |
| LuckPerms | tag **v5.5** (latest tag seen) | LuckPerms/LuckPerms tags |
| Vault | **1.7.3** (unchanged since 2020) | MilkBowl/Vault release |
| WorldEdit | tag **7.4.6** | EngineHub/WorldEdit tags |
| WorldGuard | tag **7.0.22** | EngineHub/WorldGuard tags |
| Geyser / Floodgate | No pinned version here; use geysermc.org/download. Their repos publish no GitHub release tags, so any number quoted would be unverified | GeyserMC repos (empty tag/release lists) |
| pack format, resource | 26.3 = **97.1**; 26.2 = 88.0; 26.1 = 84.0; 1.21.11 = 75.0 | minecraft.wiki Pack_format (resource table) |
| pack format, data | 26.3 = **121.0**; 26.4 = **129.0**; 26.2 = 107.1; 26.1 = 101.1 | minecraft.wiki Pack_format (data table) |
| G1GC flags | Aikar's set below, including `-XX:+UseCompactObjectHeaders` | docs.papermc.io/paper/aikars-flags |
| paperweight-userdev | `2.0.0-beta.24` in the docs example; dev bundle `26.3.build.+`; reobf no longer works from 26.1 | docs.papermc.io/paper/dev/userdev |
| spark | Bundled in Paper since 1.21; `paper.preferSparkPlugin` to prefer a standalone jar | docs.papermc.io/paper/profiling |
| Pterodactyl API rate limit | **256 requests/minute** per API user, client and application, configurable via `APP_API_CLIENT_RATELIMIT` / `APP_API_APPLICATION_RATELIMIT` | panel `config/http.php` + `RouteServiceProvider` |
| Pterodactyl key prefixes | Client `ptlc_`, Application `ptla_` | panel `app/Models/ApiKey.php` |
| Pterodactyl power signals | `start`, `stop`, `restart`, `kill` | panel `Task::POWER_ACTIONS` |
| Pterodactyl console | **WebSocket** at `GET /api/client/servers/{id}/websocket` (auth token, then `auth`, `console output`, `stats`, `status` events) | Pterodactyl API docs, console details |
| Pterodactyl panel database | MariaDB 10.11/11 or MySQL 8/9; **PostgreSQL and SQLite are not supported** for the panel | docs v2 panel requirements |
| Mineflayer | **4.39.1** (master `package.json`), Node **>= 22** (engines; the README still says 18), supports Minecraft **1.8 to 26.1** | PrismarineJS/mineflayer |
| Mineflayer 26.2–26.4 | **Not merged** at check time: open PRs for 26.2 (#4192), 26.3 (#4206, #4245), 26.4 (#4261, #4263) | GitHub PR list |
| MineflayerTestbench | `se-fbk/MineflayerTestbench` ("Scripts to use Mineflayer for testing Minecraft"); no npm package | GitHub search + npm registry |
| ViaBackwards | **Older clients on newer servers**; requires ViaVersion. ViaVersion alone is newer clients on older servers | ViaBackwards/ViaVersion READMEs |
| `-XX:ActiveProcessorCount` | Overrides CPUs used to size GC and ForkJoinPool threads; explicitly for Docker CPU partitioning; honoured without container support | Oracle Java 25 `java` man page |
| G1 GC thread ergonomics | `ParallelGCThreads` = N (N ≤ 8), else 8 + 5/8·(N−8); `ConcGCThreads` = `ParallelGCThreads`/4; `G1HeapRegionSize` defaults to ~2048 regions | Oracle Java 25 G1 tuning guide |
| PayNow.gg fees | **2.5–3.5% platform fee** by plan (Business 2.5%, Pro 3%, Free 3.5%) **+ payment-method fee**; Free plan caps at $2,000/month sales | paynow.gg pricing |
| PayNow.gg methods | **120+ payment methods** | paynow.gg |
| Workers Free limits | **100,000 requests/day**, 10 ms CPU/request, 128 MB memory, 50 subrequests, 64 env vars, 100 Workers | developers.cloudflare.com Workers limits |
| Email Routing limits | **200 routing rules/domain**, 200 destination addresses/account, 25 MiB inbound message | developers.cloudflare.com Email limits |
| PayNow.gg test environment | Separate dashboard/API/checkout (`*.canary.pn-builds.xyz`) with documented test cards; no real payments | docs.paynow.gg Test Environment |
| PayNow.gg API | Management API (orders, subscriptions, gift cards, coupons, ...), Storefront API, Gameserver API, Webhooks; OpenAPI at `api.paynow.gg/swagger/...` | docs.paynow.gg |
| PayNow.gg delivery | Command stages (purchase/renew/expire/refund/chargeback/trial), `{customer.minecraft.uuid}`-style placeholders, offline commands queue until reconnect, "execute when online" option | docs.paynow.gg Commands & Placeholders |
| PayNow.gg plugin | Official Paper plugin and GUI; a Velocity plugin is described by the owner. Exact jar file names are **unverified** (downloaded from the dashboard), so detection matches the `PayNow` prefix | docs.paynow.gg Game Servers |
| Helios Launcher | MIT, Electron + Node (`dscalzi/HeliosLauncher`) | GitHub repo metadata |
| Fabric project markers | `fabric.mod.json` + `gradle.properties` (`minecraft_version`, `loader_version`, `loom_version`); the current example targets Minecraft 26.4 and Java ≥ 25 | FabricMC/fabric-example-mod |
| Wrangler config | `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` (JSON since Wrangler 3.91.0; `wrangler.jsonc` recommended) | developers.cloudflare.com |
| PrisonTeam/Prison | version **3.3.1**, `spigot-api 1.13.2`, Java **8** toolchain, GPL v3; **no 26.x branch** | repo `gradle.properties`, `libs.versions.toml`, branches |
| Mojang EULA / Commercial Usage Guidelines | **Could not be fetched in this session** (minecraft.net timed out); the EULA checklist is marked unverified | minecraft.net (attempted) |
| Ashlar | Paper plugin + Node MCP server with 9 `mc_*` tools; Paper **26.2** tested (build 124), **26.3** tested (build 5, alpha, same jar, `api-version` 26.2), 26.x expected; **Java 25**; no 1.21.x, Folia or Bedrock | CogFlux/ashlar README |

### Brief claims that did not check out

The brief's numbers were treated as claims, not facts. Corrected here so nobody copies
them:

- **Purpur 26.3 build 2654** - build 2654 exists, but it is not the latest: 26.3 is at
  **2662**, and 26.4 is at **2666**. Pin a build only if you have a reason.
- **ViaVersion 5.13.0** - the latest release is **5.13.2**.
- **Velocity 4.3.1** - the latest release is **v4.4.1**.
- **"Paper 26.1 Mojang mappings"** - 26.1 is a real Paper line, and Paper has shipped
  Mojang-mapped runtimes since 1.20.5, but the paperweight page says reobfuscation stops
  working from 26.1+, so "Mojang mappings" is right for modern versions. The exact
  mapping setup for 26.1 specifically is **unverified** beyond that page.
- **pack_format 97/104** - 97.1 is the *resource* pack format for 26.3 (verified). 104 did
  not appear in the published tables at check time: **unverified**. Data pack formats are
  different numbers (121.0 for 26.3, 129.0 for 26.4).
- **Java 25** - correct for Paper 26.1+, Purpur 26.x and Velocity (all verified). A plugin
  can still target an older release while running on a Java 25 toolchain.
- **Pterodactyl rate limit 240/min** - the panel defaults to **256/min** per API user
  (`config/http.php`). Respect the real limit; it is configurable per instance.
- **Console SSE stream** - the Pterodactyl console is a **WebSocket**
  (`/api/client/servers/{id}/websocket`), not SSE. The deploy template uses the socket and
  waits for events, never fixed sleeps.
- **Mineflayer 4.39.0** - the current package is **4.39.1**; its 26.1 cap is confirmed, and
  26.2–26.4 support is in unmerged PRs.
- **"Bridged by ViaVersion"** - an older Mineflayer client on a newer server needs
  **ViaVersion + ViaBackwards**. ViaVersion alone bridges newer clients to older servers.
- **4-core JVM numbers** - replaced by the derivation in §6. The owner's server is
  **6 logical cores**, and the flags are parameterized by core count and allocation.
- **PayNow 2.5%** - that is the Business plan's platform fee; the range is **2.5-3.5%**
  by plan, plus the payment-method fee. At $0 you are on the **Free** plan: 3.5% and a
  $2,000/month sales cap. `120+ methods` is verified.
- **Romanica figures** - ~71 Discord members and ~$25/month hosting are the owner's
  estimates, **unverified**; the revenue table is a model, not a projection.
- **Prison26 supports 26.3** - **unverified and contradicted**: PrisonTeam/Prison's master
  and bleeding build against Spigot 1.13.2 with a Java 8 toolchain, and it has no 26.x
  branch. Use it as a design reference, not a 26.x implementation.
- **Competitor online counts** (e.g. TalonMC) - omitted: volatile and unverifiable.
- **"No-sandbox testing via a 100% coupon"** - **unverified**. What PayNow documents is a
  separate test environment with test cards (`4242 4242 4242 4242`, etc.); use that.
- **PayNow plugin jar names (`paynow-gui`, Velocity)** - **unverified**: the plugin is
  downloaded from the dashboard and file names vary. Detection matches the `PayNow`
  prefix and labels GUI/Velocity jars by the words in their names.

## 1. JDK detection

What CodeDen probes (bounded, cached, no polling):

- `java -version` on PATH (stderr on most JDKs), parsing the major from
  `openjdk version "25.0.3"` / `java version "1.8.0_..."` / `25.0.3`.
- Gradle's wrapper JVM (the wrapper starts with whatever `java` it finds, then may use a
  toolchain). `JAVA_HOME` and Gradle toolchains can still select another JDK at build
  time, which is why the report separates the host JVM from the project's declared
  toolchain.

"JDK detected" is not the same as "the project's toolchain is satisfied". Gradle can run
on Java 17 and compile with a Java 25 toolchain if it is installed (or auto-provisioned by
a toolchain resolver). The report therefore separates:

- `java` - what the host JVM is;
- `gradle` - whether a wrapper exists and which distribution it pins;
- `minecraftBuild` - the combined verdict:
  - `gradle-jdk25`: a Gradle wrapper/plugin project with Java 25 available;
  - `gradle-other-jdk`: a Gradle project but the detected JDK is not 25 (Paper 26.1+
    needs 25; older Paper lines needed 21);
  - `unavailable`: no Gradle project or no JDK at all.

Every verdict carries `reasons[]` with a stable code and a human detail, so the UI never
has to guess: `project-dir-missing`, `jdk-not-found`, `jdk-unparseable`,
`jdk-older-than-expected`, `gradle-wrapper-missing`, `plugin-yml-missing`,
`server-dir-missing`, `docker-not-found`.

Installing a JDK is **not** a CodeDen action. The settings surface shows the state and
points at your package manager or adoptium.net.

## 2. Gradle plugin projects

The verified Paper setup (docs.papermc.io/paper/dev/project-setup) is:

```kotlin
// build.gradle.kts
repositories {
  maven("https://repo.papermc.io/repository/maven-public/") { name = "papermc" }
}
dependencies {
  compileOnly("io.papermc.paper:paper-api:26.3.build.+")
}
java {
  toolchain.languageVersion.set(JavaLanguageVersion.of(25))
}
```

Rules that matter in this stack:

- **`compileOnly` for paper-api**: the server already provides it. Bundling it makes a
  plugin that breaks on the next server update.
- **Pin a build**: `26.3.build.+` is convenient while developing, but reproducible builds
  pin an exact build (the `+` resolves at build time).
- **Shadow only what the server lacks.** Relocate shaded libraries
  (`com.gradleup.shadow`'s `relocate`) so a plugin can't clash with another plugin's copy.
- **`plugin.yml` (or `paper-plugin.yml`) in `src/main/resources`.** `api-version` is
  required for a modern plugin: without it Paper treats the plugin as legacy and warns.
  Valid values are 1.13–26.3.
- **Dependencies drive load order**, not the folder listing:
  - `depend: [Vault, WorldEdit]` - the plugin does not load without them;
  - `softdepend: [LuckPerms]` - load after them when present, but keep working without;
  - `loadbefore: [...]` - load before them;
  - `provides: [...]` - alias for another plugin's API.
- **Gradle wrapper**: commit `gradlew`, `gradlew.bat` and
  `gradle/wrapper/gradle-wrapper.{jar,properties}`. CodeDen never generates or downloads a
  wrapper.
- **JDK gate**: CodeDen resolves a `./gradlew` check to the platform wrapper and refuses to
  start it with a clear message when the detected Java is older than the major the build
  declares (`JavaLanguageVersion.of(N)`, `sourceCompatibility`/`targetCompatibility`).
  When no declared major is found, it runs the build and lets Gradle report.

### paperweight (NMS / server internals)

- `id("io.papermc.paperweight.userdev")` plus
  `paperweight.paperDevBundle("26.3.build.+")`: the dev bundle replaces paper-api.
- This is the only supported way to use NMS; redistributing a server jar is not.
- From **26.1+**, Paper no longer supports obfuscated plugins (Mojang stopped obfuscating
  the server jar), so there is no `reobfJar` step to depend on. For 1.20.5–1.21.11 the
  mappings story still applies.
- The dev bundle is heavy and downloads from Paper's Maven. CodeDen does not fetch it; run
  `./gradlew` yourself (or through the check rails) when the machine can afford it.

## 3. The fixed plugin stack

Seven third-party plugins. Versions above; install from the projects' own download pages.
Plugin configs live in `plugins/<PluginName>/`.

| Order | Plugin | Role | Load-order notes |
|---|---|---|---|
| 1 | **LuckPerms** | Permissions/groups | Load early; other plugins query its API. Storage: its own config (choose SQLite or a shared DB for a network). |
| 2 | **Vault** | Abstraction for economy/permissions/chat | Provides `Economy`/`Permission`/`Chat` services to plugins. Must load before consumers. |
| 3 | **ViaVersion** | Protocol compatibility for newer clients | On the backend when it is the only server; on the **proxy** in a network (see below). |
| 4 | **Geyser-Spigot** | Bedrock↔Java translation | Needs Floodgate for Bedrock auth; can live on the proxy (Geyser-Velocity) instead. |
| 5 | **Floodgate-Spigot** | Bedrock authentication/key sharing | Must be present where Geyser is, and its key shared with the proxy in a network. |
| 6 | **WorldGuard** | Regions/protection | `depend`s on WorldEdit. |
| 7 | **WorldEdit** | Block operations/schematics | WorldGuard's dependency; both are used by protection plugins. |

`plugins/*.jar` order on disk is **not** load order: Bukkit sorts by dependency graph. The
table above is the intended *logical* order for configuration (a permissions source
first, the abstraction second, then protocol/Bedrock, then region tools), which is what
the brief asked for. Declare it in each plugin's `plugin.yml` where it matters
(`softdepend`/`depend`) rather than expecting folder order to do anything.

### Proxy variant (Velocity)

In a network, the proxy owns the player connection:

- **Proxy**: Velocity, ViaVersion (ViaVelocity/ViaVersion on Velocity), Geyser-Velocity,
  Floodgate-Velocity, LuckPerms-Velocity if you want permissions on the proxy.
- **Backends**: Paper/Purpur, WorldGuard, WorldEdit, Vault, LuckPerms (if not on proxy).
- **Geometry**: players connect to the proxy (25565 TCP); Bedrock clients connect to
  Geyser (19132 UDP by default) on the proxy; the proxy talks to backends over a private
  network. Backends set `online-mode=false`; the proxy authenticates.
- **Modern forwarding**: set `player-info-forwarding-mode = "modern"` in `velocity.toml`,
  and in `config/paper-global.yml`:

  ```yaml
  proxies:
    velocity:
      enabled: true
      online-mode: true      # match velocity.toml's online-mode
      secret: "..."          # exactly forwarding.secret's contents
  ```

  The secret lives in the proxy's `forwarding.secret` file. **Never commit it.** Keep it
  out of the repo (`.gitignore`), inject it from secret storage or an operator-run command,
  and rotate it if it ever leaked. A mismatched secret is the classic "unable to verify
  player info" failure.
- Cross-server plugins: check whether each plugin is proxy-side or backend-side before
  installing both.

## 4. Custom systems as project-code patterns

These are patterns for **your** plugin (`com.example.imperium`), not code CodeDen ships.
Each section is a starting architecture an agent can scaffold in a project. Keep the
module boundaries (checks, punishment, storage, UI) separate.

### 4.1 Anti-cheat

Architecture:

```
anticheat/
  check/            one class per check, a common interface
    Check.java      name(), type(), flag(Player, CheckData)
    MovementCheck   CombatCheck   ItemCheck   PacketCheck
  vl/               violation levels per player per check
  punish/           PunishmentManager (warn -> kick -> tempban)
  packet/           Netty pipeline hooks
```

- **Check contract**: `CheckType { MOVEMENT, COMBAT, ITEM, PACKET }`; every check returns
  a flag with evidence (values, max, tick) - never a bare boolean.
- **VL thresholds**: store `(playerId, checkName, vl, lastFlagAt)`. Decay VL over time
  (e.g. -1 per 30 s of clean play) and escalate at configured thresholds. Never ban on a
  single flag; average over a window.
- **Punishment manager**: one place that decides the consequence from VL + config, so
  checks stay pure. It writes a moderation record and syncs the vanilla ban list when it
  bans.
- **Netty hooks**: inject a handler into the player's pipeline
  (`channel.pipeline().addBefore("packet_handler", "imperium_anticheat", handler)`).
  Decode with the server's packet types, not hand-rolled byte offsets. Use Paperweight
  and **Mojang mappings** on 1.20.5+ (or Paper 26.x), and remember that packet classes
  move between versions: isolate them behind an adapter layer so a version bump touches
  one package.
- **Threading**: Netty handlers run off the main thread. Do cheap inspection there and
  hand results to the main/region thread before touching the world or player state.
- **Folia**: a regionised server has no single main thread. Use the region scheduler for
  the player's location (`server.getRegionScheduler()`), the entity scheduler for
  player-bound state (`player.getScheduler()`), and the async scheduler for I/O
  (`server.getAsyncScheduler()`). A `BukkitRunnable` that assumes the global thread is a
  bug on Folia. Mark `folia-supported: true` only when this is done.
- **Anti-false-positive hygiene**: exempt creative/spectator, grace after teleport or
  join (`player.getLastTeleport`-style timestamps of your own), and ping compensation
  using `Player#getPing()`.

### 4.2 Block protection and rollback

Schema (SQLite by default; see the storage note below):

```sql
CREATE TABLE block_changes (
  id          BIGSERIAL PRIMARY KEY,
  world       TEXT NOT NULL,
  x INT NOT NULL, y INT NOT NULL, z INT NOT NULL,
  old_state   TEXT NOT NULL,
  new_state   TEXT NOT NULL,
  player_uuid UUID,
  player_name TEXT,
  cause       TEXT NOT NULL,          -- BREAK, PLACE, EXPLOSION, ...
  region_id   TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX block_changes_pos    ON block_changes (world, x, y, z, created_at);
CREATE INDEX block_changes_player ON block_changes (player_uuid, created_at);
CREATE INDEX block_changes_time   ON block_changes (created_at);
```

- Log on `BlockBreakEvent`/`BlockPlaceEvent` with `event.getBlockReplacedState()`, and for
  explosions/pistons decide explicitly (log the whole batch under one cause).
- **Storage**: SQLite is the default and is enough for one server. A panel-managed
  database is MySQL/MariaDB (Pterodactyl's database feature and the panel itself do not
  support PostgreSQL); PostgreSQL is only an option if you run it yourself outside the
  panel. The schema above is written for PostgreSQL (`BIGSERIAL`, `TIMESTAMPTZ`,
  `UUID`); on SQLite use `INTEGER PRIMARY KEY AUTOINCREMENT`, `TEXT` timestamps and
  `TEXT` UUIDs, and on MySQL `BIGINT AUTO_INCREMENT`, `TIMESTAMP`, `CHAR(36)`.
- Rollback query by player, time window, region or radius, newest first, restoring the
  oldest `old_state` per position so repeated edits converge. Do it in batches on the
  region thread, never all at once in one tick.
- **Pruning**: delete rows older than the retention window (a scheduled async job), and
  cap by size. Rollback data grows without bound otherwise.
- Denormalise `player_name` for operators, but key on UUID.
- WorldGuard can own "who may build here"; this table answers "what changed and undo it".
  Use both: protection prevents, rollback repairs.

### 4.3 Economy via Vault

```java
public final class ImperiumEconomy implements Economy {
  @Override public boolean isEnabled() { return true; }
  @Override public String getName() { return "Imperium"; }
  @Override public double getBalance(OfflinePlayer p) { return ledger.balance(p.getUniqueId()); }
  @Override public EconomyResponse withdrawPlayer(OfflinePlayer p, double amount) {
    if (amount < 0) return new EconomyResponse(0, 0, EconomyResponse.ResponseType.FAILURE, "negative");
    return ledger.apply(p.getUniqueId(), -amount, "withdraw");
  }
  // depositPlayer, has, createPlayer, ... 
}
```

Register in `onEnable`:

```java
ServicesManager sm = getServer().getServicesManager();
sm.register(Economy.class, economy, this, ServicePriority.Normal);
```

- The ledger is the source of truth: append-only `transactions(id, uuid, delta,
  balance_after, reason, ref, created_at)` with a unique `ref` for idempotency. Balance is
  a projection, not a mutable column you trust.
- Wrap every mutation in a transaction and update `balance_after` in the same statement
  (`SELECT ... FOR UPDATE` on PostgreSQL; SQLite serialises writes).
- Give Vault a narrow adapter; expose a richer service to your own plugins.
- Never double-register an economy provider (Vault picks one; two providers is a silent
  conflict). Check `sm.getRegistration(Economy.class)` first.

### 4.4 Chat

- Channels (`global`, `staff`, `trade`, ...), each with a format and a permission.
- Format with Adventure `Component` (`MiniMessage`), never legacy `§` strings for new code.
- Filter (profanity/spam/links) before broadcast, with a configurable state (allow, mask,
  block, review). Log filtered messages for moderation.
- Paper's chat event API is asynchronous: do not touch the world from it.

### 4.5 Moderation

```sql
CREATE TABLE punishments (
  id BIGSERIAL PRIMARY KEY,
  target_uuid UUID NOT NULL, target_name TEXT, staff_uuid UUID, staff_name TEXT,
  kind TEXT NOT NULL,               -- WARN, MUTE, KICK, BAN
  reason TEXT, created_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, -- NULL = permanent
  active BOOLEAN NOT NULL DEFAULT true,
  ban_list_synced BOOLEAN NOT NULL DEFAULT false
);
```

- Temp bans: `expires_at`; a scheduler (or a join check) lifts expired ones, and a plugin
  restart must not lose them (the DB is the source of truth).
- Sync with the vanilla ban list (`ban-list.json` via the server's BanList API) so a
  player can't bypass by connecting while the plugin is down. Reconcile at startup.
- Storage: SQLite on one server; MySQL/MariaDB if you use the panel's database feature;
  PostgreSQL only as an external database you run yourself.
- Audit every staff action with staff UUID and reason.

### 4.6 GUIs

Use the inventory **holder pattern**, not title matching:

```java
final class MenuHolder implements InventoryHolder {
  private final Map<Integer, Consumer<Player>> actions = new HashMap<>();
  private Inventory inv;
  @Override public Inventory getInventory() { return inv; }
}
```

`event.getInventory().getHolder() instanceof MenuHolder menu` is the only safe test
(titles are player-visible text and collide). Click handling checks the holder, then the
slot action; cancel the event by default. Keep menu building and action handling
separate classes.

### 4.7 Player data and profiles

- Profile per UUID: name history, rank, playtime, balances, settings, last seen.
- Cache in memory; write asynchronously (never on the main thread) and flush on quit and
  periodically. SQLite by default; PostgreSQL for a network.
- Never key on username.
- Prefer Paper's `PlayerProfile`/PDC for small per-player data the server owns; keep
  your own tables for anything you query across players.

### 4.8 Commands and events

- Paper's Brigadier command API (`LifecycleEventManager`) for commands with typed
  arguments and suggestions; `plugin.yml` `commands:` only for legacy/simple ones.
- Register listeners in `onEnable`; one listener class per concern, no giant
  `onEvent` switch.
- Custom events extend `Event` with a `HandlerList` static - keep them for API you expose
  to other plugins, not for internal flow (call a method instead).

### 4.9 Particles and sound

- Paper's `ParticleBuilder`/`Location#spawnParticle` and Adventure `Sound`; the server
  sends them, clients never see your code.
- Budget them: a particle per tick per player per check is a TPS loss. Rate-limit effects
  and make them configurable (`effects.yml`).
- On Folia, spawn from the region that owns the location.

### 4.10 Prison core (`PrisonCore`)

```
prison/
  mine/       Mine, MineRegion, RefillScheduler, MineRepository
  rank/       Rank, Prestige, Rebirth, RankService, LadderRepository
  season/     SeasonService, ResetVault, CarryOverRules, SeasonArchive
```

- **Mines A→Z**: each mine is a WorldGuard region plus a weighted block palette,
  `resetSeconds`, `nextResetAt`, `requiredRank` and `percentMined` trigger. Refill on the
  region thread (Folia) with a weighted random fill; snapshot the region so a crash
  mid-refill can resume rather than leave a half-mined pit.
- **Prestige mines**: a second tier keyed by prestige level; gate by permission/rank, not
  by a hardcoded list.
- **Refill timers**: one scheduler per mine, persisted `nextResetAt` so a restart doesn't
  reset the clock. Announce at 5s/1s if you like, but never busy-wait.
- **Rank/prestige/rebirth ladders**: data-driven (`rank.yml` or a table)
  `{ id, cost, multiplier, perks, next }`. Prestige resets the rank ladder for a permanent
  multiplier; rebirth resets prestige for a meta currency. One service owns each
  transition and writes an audit row.
- **Season reset + Reset Vault + carry-over rules**: `ResetVault` is the explicit list of
  what resets (mines, ranks, balances, gang banks, season currency) and what carries over
  (cosmetics, purchased ranks, crate keys - decide per item, write it down). The reset is
  a single transaction: archive to `season_archive`, then apply, then announce. Never
  delete without an archive.

### 4.11 Pickaxe

- `PickaxeItem` = an `ItemStack` with PDC keys (`pickaxe_id`, `level`, `xp`, `skin`) plus
  a DB row as the source of truth; the item is a view, re-synced on join.
- Enchant registry: `Enchant { id, maxLevel, rarity, apply(BlockBreakEvent, ctx) }`.
  Examples of the *class*: **Nuke** (break a radius), **Meteor** (falling blocks around
  the target), **Auto-Sell** (route drops through the economy service). Each one is a
  class, config-driven, with a level curve.
- Enchant slots come from the tier; rerolling costs **crystals**; **skins** are cosmetic
  (custom model data / item model), never stats.
- XP comes from mined blocks; level-ups are a pure function, announced to the player.

### 4.12 Gangs

```sql
CREATE TABLE gangs (id INTEGER PRIMARY KEY, name TEXT UNIQUE, tag TEXT, owner_uuid TEXT,
  balance INTEGER DEFAULT 0, xp INTEGER DEFAULT 0, level INTEGER DEFAULT 1,
  hq_region TEXT, created_at TEXT);
CREATE TABLE gang_members (gang_id INTEGER, player_uuid TEXT, role TEXT,
  joined_at TEXT, PRIMARY KEY (gang_id, player_uuid));
CREATE TABLE gang_wars (id INTEGER PRIMARY KEY, gang_a INTEGER, gang_b INTEGER,
  started_at TEXT, ends_at TEXT, score_a INTEGER DEFAULT 0, score_b INTEGER DEFAULT 0);
```

- Bank operations go through one service with a ledger (the same rule as §4.3).
- HQ is a WorldGuard region owned by the gang; permissions map gang roles to region flags.
- Missions are data-driven objectives (`MINE_BLOCKS`, `KILLS`, `SELL_VALUE`) with progress
  on the gang row; wars are time-boxed scores with a settled reward.
- Leaderboards: read from a projection, cache for a minute, never query per tick.

### 4.13 PvP

- **KOTH**: a capture region (WorldGuard), a scoreboard, a tick task that awards points to
  the capturing gang/player, a winner payout, then a cooldown.
- **Envoys**: scheduled airdrops at random safe locations; the chest is a container with a
  loot table; guard it with a region so only the finder can open it first.
- **Black-market PvP**: a contested zone where the black market opens; flag the region
  PvP-on and track kills for contraband.
- **Tournaments**: a bracket state machine (`WAITING → ROUND → FINAL → DONE`), persisted so
  a restart resumes; teleport players only through the region scheduler on Folia.

### 4.14 BlackMarket

- **Gems** are a second currency with their own ledger (do not overload the Vault
  balance); the black market prices in gems.
- **24h rotation**: a seeded offer set per day (`seed = floor(epochDay)`) persisted on first
  read, so every server sees the same offers and a restart doesn't reroll them.
- **Contraband drops**: items with a source tag, confiscatable by wardens (ties into §4.15).

### 4.15 Legal system

```sql
CREATE TABLE behavior_points (player_uuid TEXT PRIMARY KEY, points INTEGER DEFAULT 0,
  updated_at TEXT);
CREATE TABLE legal_records (id INTEGER PRIMARY KEY AUTOINCREMENT, player_uuid TEXT,
  player_name TEXT, kind TEXT, charge TEXT, points INTEGER, staff_uuid TEXT,
  created_at TEXT, expires_at TEXT, active INTEGER DEFAULT 1);
CREATE TABLE sentences (id INTEGER PRIMARY KEY AUTOINCREMENT, player_uuid TEXT,
  cell_region TEXT, started_at TEXT, ends_at TEXT, reduction_seconds INTEGER DEFAULT 0,
  parole_at TEXT, status TEXT DEFAULT 'SERVING');
CREATE TABLE trials (id INTEGER PRIMARY KEY AUTOINCREMENT, player_uuid TEXT,
  warden_uuid TEXT, verdict TEXT, sentence_seconds INTEGER, held_at TEXT);
```

- Behavior points rise on crimes (griefing flags, PvP in safe zones, contraband) and decay
  with clean play; thresholds trigger a wanted state.
- Arrest: a warden (a player with the permission, and in tests a **warden bot**) jails the
  target in a cell region, opens a sentence row and teleports through the region scheduler.
- Sentence reduction: mining/work in jail subtracts seconds (`reduction_seconds`), parole
  shortens with conditions, release clears the region and the sentence status.
- Trials: a UI where a warden presents evidence and the accused responds; verdict and
  sentence are recorded, never computed in the chat listener.
- Records are append-only; "active" is a projection, and staff edits are audited.

### 4.16 Events

- Daily/weekly quests: a rotating definition list with progress counters per player.
- Flash mines, bosses, drop parties, payday and frenzies: each an `Event` with
  `start()`, `tick()`, `cancel()`, a broadcast and a reward, driven by a scheduler.
- **Raffle/coinflip**: optional, and flagged. Many server-list and payment-processor rules
  require odds to be displayed and restrict gambling for minors; if you include them,
  show odds, cap stakes, and consider disabling them entirely. This is a caution, not a
  recommendation to include them.

### 4.17 Seasons

- A 2-3 month cycle with a published calendar, a `Season` row `{ id, started_at, ends_at,
  theme, rewards }` and a pre-reset notice.
- Reset day: stop accepting new season currency, archive, apply `ResetVault` and
  carry-over rules (§4.10), restart, announce, and run a welcome-back event.
- Season rewards come from the archive (top ranks, gang standings, legal records), so a
  player's history survives the reset even when their balance does not.

## 5. Server configuration hierarchy

Order in which you meet the files on a Paper/Purpur server (later overlays earlier):

1. **`server.properties`** - vanilla-level: port, online-mode, world name/seed, resource
   pack, max players, view/simulation distance.
2. **`bukkit.yml`** - Bukkit-level: chunk GC periods, spawn limits per world, aliases.
3. **`spigot.yml`** - Spigot-level: entity activation ranges, item merge radius, bungee
   (`settings.bungeecord`), messages.
4. **`config/paper-global.yml`** - Paper-wide: proxies (`proxies.velocity.*`), chunk
   loading, packet limiter, spark, Unsafe settings.
5. **`config/paper-world-defaults.yml`** - Paper defaults every world inherits
   (anti-xray, entity per-chunk limits, redstone, despawn).
6. **`<world>/paper-world.yml`** - per-world overrides in each world folder.
7. **`purpur.yml`** - Purpur's settings (global plus `world-settings.<world>`), verified
   from purpurmc.org's configuration docs.
8. **`commands.yml`** - command aliases and overrides.
9. **`plugins/<Name>/config.yml`** - each plugin's own config, read at plugin enable and
   `/reload` (prefer a full restart for config changes).

Precedence rule of thumb: the most specific file wins within a tier, and Paper's tiers
override Bukkit/Spigot/vanilla; Purpur sits on top of Paper. Keep diffs of these files in
the repo, but keep secrets (`forwarding.secret`, DB passwords, RCON) out.

## 6. JVM flags (G1GC), parameterized by cores and allocation

The verified Aikar set is the baseline. In a container the JVM may not see the panel's
CPU cap (a soft cap, not always a cgroup quota the JVM reads), so the processor count is
passed explicitly and the GC thread counts are derived from the cores you actually get.

### Derivation (verified ergonomics)

From Oracle's Java 25 G1 tuning guide and `java` man page:

- `-XX:ActiveProcessorCount=N` overrides the CPUs the VM uses for GC and ForkJoinPool
  sizing; the man page names Docker CPU partitioning as its use.
- `ParallelGCThreads` = N when N ≤ 8, otherwise 8 + 5/8·(N−8).
- `ConcGCThreads` = `ParallelGCThreads` / 4 by default.
- `G1HeapRegionSize` defaults to roughly 2048 regions over the max heap (max 32M).

| Logical cores | ActiveProcessorCount | ParallelGCThreads | ConcGCThreads (default) |
|---|---|---|---|
| 2 | 2 | 2 | 1 |
| 4 | 4 | 4 | 1 |
| **6 (this server)** | **6** | **6** (ergonomic) - the owner's profile pins **3** | **1-2** - pinned **1** |
| 8 | 8 | 8 | 2 |
| 12 | 12 | 10 (8 + 5/8·4) | 2-3 |
| 16 | 16 | 13 (8 + 5/8·8) | 3 |

These are ergonomic starting points, not tuning: profile before pinning them. On this
shared 6-core box the owner's profile deliberately pins **half** the GC threads
(`ParallelGCThreads=3`, `ConcGCThreads=1`) so Netty, async chunk work and plugins keep
CPU during young collections; the JVM default would have been 6 and 1-2. That profile
is the worked example below.

### Thread budget on 6 cores

| Pool | Count (guidance) | Notes |
|---|---|---|
| Main server tick | 1 | The tick thread |
| Netty event loop / IO | ~2 | Paper's network workers; too many steals tick time |
| Async (chunks, plugins, DB) | ~1-2 | Keep DB and file writes here, off the tick |
| GC | 4 (3 parallel + 1 concurrent) | Runs in pauses and concurrently |
| **Total runnable** | ~8-9 | Oversubscription is expected: GC and IO don't all run at once |

Set these counts explicitly (`paper-global.yml` chunk-system values, GC flags) instead of
letting each component size itself from the host's CPU count.

In a multi-container split, `ActiveProcessorCount` follows the **container's share** of
the cores, not the host's total: a backend allocated 4 of the 6 cores uses
`ActiveProcessorCount=4` (the brief's per-backend number), while the full 6-core profile
above applies to a server that owns all 6. The total profile is unchanged; only the
per-container split changes.

### Memory: `-Xmx` from the allocation

Pterodactyl enforces RAM as a hard cap (the container is OOM-killed), so the heap must
sit comfortably below the allocation, around 90%, leaving room for metaspace, code
cache, thread stacks, Netty and native libraries.

| Allocation | `-Xmx` (≈90%) | Typical use |
|---|---|---|
| 1G | 768M–900M | Velocity proxy (512M heap is enough for a small network) |
| 2G | 1.8G | small Paper server |
| 4G | 3.6G | plugin-heavy Paper server |
| 5.5G | 4.9G | backend in the 12G example |
| 8G | 7.2G | busy Paper server |
| 12G | 10.8G | one big server |

`-Xms` = `-Xmx` and `-XX:+AlwaysPreTouch` (Aikar's argument: G1 does better with the
whole heap committed). Inside a dedicated allocation that is safe, but it means the JVM
really reserves the heap: never set `-Xmx` above the allocation.

### The 6-core / 12 GB worked example

Split: 1G proxy + 2 × 5.5G backends = 12G of allocations. **At most 2 backends + 1
proxy fit on 12GB, regardless of core count** - RAM is the limit, not CPU.

Backend (5.5G allocation, 6 cores):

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

Proxy (1G allocation, 512M-1G heap, 2 cores):

```bash
java -Xms768M -Xmx768M -XX:ActiveProcessorCount=2 -XX:+UseG1GC \
  -XX:G1HeapRegionSize=4M -XX:+UnlockExperimentalVMOptions \
  -XX:+ParallelRefProcEnabled -XX:+AlwaysPreTouch -XX:MaxInlineLevel=15 \
  -jar velocity.jar
```

- `G1HeapRegionSize=8M` on the backend: about 600 regions at 4.9G, and 8M keeps ordinary
  allocations out of the "humongous" path (Aikar's argument; the ergonomic default at
  4.9G would be 4M, aiming at 2048 regions).
- `4M` on the proxy: Velocity's own start scripts use 4M.
- **No `-XX:+UseLargePages` in a container**: huge pages are host-level, often
  unavailable inside a container, and can fail the JVM start or waste memory.
  `AlwaysPreTouch` stays, for the heap itself.
- `UseCompactObjectHeaders` needs Java 24+: drop it on an older JDK.
- GC logging (Java 11+): `-Xlog:gc*:logs/gc.log:time,uptime:filecount=5,filesize=1M`.
- The brief's 4-core-specific numbers are replaced by this derivation: the owner's
  server is **6 logical cores**, and every value above is derived from that plus the
  allocation.

## 7. spark profiling

Paper bundles spark since 1.21 (verified).

```
/spark profiler start --timeout 600
# ... reproduce the lag for 10 minutes ...
/spark profiler stop
/spark tps
/spark health
```

The report URL can be shared with a plugin developer. To use a newer standalone spark,
drop its jar in `plugins/` and set the `paper.preferSparkPlugin` system property to
`true`. Heap dumps (`/spark heapsummary`) are for memory suspicion, not lag.

Rules: profile while the problem happens; one change at a time; compare against a
baseline; never trust a report that includes a full GC storm or world generation.

## 8. Docker/compose and GitHub Actions deploy

Deployment is **user-run**: CodeDen documents it and, if you ask it to run a deploy
command, the approval gate asks you first. It never deploys on its own.

### compose (template)

```yaml
# docker-compose.yml - verify the image tag on Docker Hub before use.
services:
  paper:
    image: eclipse-temurin:25-jre
    working_dir: /server
    command: >
      java -Xms4G -Xmx4G -XX:+UseG1GC -XX:+AlwaysPreTouch
      -jar paper.jar --nogui
    volumes:
      - ./server:/server
      - ./server/logs:/server/logs
    ports:
      - "25565:25565"     # Java; expose only via the proxy in a network
      - "19132:19132/udp" # Bedrock via Geyser; drop if Geyser runs elsewhere
    restart: unless-stopped
    stdin_open: true
    tty: true
```

Keep the server directory (jars, worlds, `server.properties`, plugins) on the host
volume, not in the image. Do not bake `forwarding.secret` into an image layer: mount it.

### GitHub Actions (template)

```yaml
name: build-and-deploy
on:
  push:
    branches: [main]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: "25" }
      - uses: gradle/actions/setup-gradle@v4
      - run: ./gradlew build --no-daemon
      - uses: actions/upload-artifact@v4
        with: { name: plugin-jar, path: build/libs/*.jar }
  deploy:
    needs: build
    # A self-hosted runner on (or beside) the server is the safest target:
    # runners.on the game host can see the server folder without SSH keys.
    runs-on: [self-hosted, minecraft]
    if: github.ref == 'refs/heads/main'
    steps:
      - uses: actions/download-artifact@v4
        with: { name: plugin-jar, path: deploy }
      - run: cp deploy/*.jar "$MC_SERVER_DIR/plugins/"
      - run: "$MC_RESTART_CMD"   # e.g. a systemd unit or a restart script
```

Notes:

- The deploy job needs a runner with access to the server; secrets (`RCON_PASSWORD`,
  SSH keys) go in GitHub Secrets, never in the workflow.
- Prefer "copy the jar and let the operator restart" to an automatic restart during a
  build: a plugin can break the server, and a restart loop is worse.
- On this machine Docker is **not installed** (checked 2026-12-16), so the compose path
  is documentation only here.
- CodeDen's own CI conventions apply to CodeDen, not to your game server; this is a
  template for your repo.

### Pterodactyl / Birdflop panel hosting

The owner's stack runs under a Pterodactyl panel (Birdflop-style hosting). Constraints
that change the JVM and deploy advice:

- **RAM is a hard cap.** The container is OOM-killed when it exceeds its allocation, so
  `-Xmx` stays around 90% of the allocation (the table in §6). An OOM kill looks like a
  silent restart in the panel: check the panel's console/log for the kill before blaming
  the plugin.
- **CPU may be a soft cap.** When the panel's limit is not a cgroup quota the JVM can
  read, the JVM sizes GC and ForkJoinPool threads from the host's cores. Pass
  `-XX:ActiveProcessorCount=<logical cores>` (6 here) explicitly; it is honoured even
  without container support (Oracle's man page).
- **No large pages.** `-XX:+UseLargePages` (and relying on transparent huge pages) is a
  host-level feature that commonly fails or wastes memory inside a container. Leave it
  out.
- **Backups are full snapshots.** Wings archives the server's files (optionally
  excluding configured ignored files) - not incremental, and not a database dump. Take
  a backup before every deploy, and remember a SQLite file is only consistent if the
  server was stopped (or you use SQLite's backup API).
- **Databases.** The panel itself runs on MariaDB/MySQL (PostgreSQL and SQLite are
  unsupported), and its per-server database feature creates MySQL/MariaDB databases.
  Your plugin's default can stay SQLite; use the panel database only if you want it
  managed there. PostgreSQL is external-only (you run it).
- **RAM planning.** Keep the sum of allocations under the node's RAM. Backends need
  4-6G each depending on plugins; the proxy 0.5-1G:

  | Node RAM | Example split |
  |---|---|
  | 12G | 1G proxy + 2 × 5.5G backends |
  | 16G | 1G proxy + 3 × 5G backends |
  | 24G | 1G proxy + 4 × 5.75G backends |
  | 32G | 1G proxy + 5 × 6.2G backends |

  These are allocation sums, not heap: each JVM still keeps ~10% headroom.

### Pterodactyl Client API (guidance, not a bundled service)

Base URL `https://<panel>/api/client`, `Authorization: Bearer <key>`,
`Accept: application/json`. A **Client API key** (`ptlc_`) acts as you on servers you own.
The **Application API** (`ptla_`) is admin-wide: do not use it by default.

**Rate limit:** 256 requests/minute per API user by default (verified in the panel's
`config/http.php`; the brief's 240 was wrong). Handle `429` by backing off - never by
retrying in a loop.

| Need | Endpoint (client API) |
|---|---|
| Account / servers | `GET /`, `GET /servers/{id}` (includes SFTP details) |
| Resources | `GET /servers/{id}/resources` |
| Power | `POST /servers/{id}/power` `{ "signal": "start" \| "stop" \| "restart" \| "kill" }` |
| Console | `GET /servers/{id}/websocket` → `{ data: { token, socket } }`, then the WebSocket protocol |
| Send a command | `POST /servers/{id}/command` `{ "command": "say hi" }` |
| Files | `GET /files/list?directory=/`, `GET /files/contents?file=/x`, `POST /files/write?file=/x` (raw body), `POST /files/delete` `{ "root": "/", "files": ["x"] }` |
| Backups | `GET/POST /backups`, `POST /backups/{id}/restore`, `POST /backups/{id}/lock`, `DELETE /backups/{id}` |

**The console is a WebSocket, not SSE** (the brief said SSE; the docs and the route say
WebSocket). Connect to `socket`, send
`{"event":"auth","args":["<token>"]}`, then you receive `auth success`, `status`,
`console output`, `stats`, and `token expiring`/`token expired` (tokens last about
10 minutes; re-auth with a fresh one). Readiness is an event match on `Done (`, never a
fixed sleep.

Stats fields: `memory_bytes`, `memory_limit_bytes`, `cpu_absolute`, `disk_bytes`,
`state`, `network`. `cpu_absolute` is percent of **one core** and ignores the server's
limit (Wings' own comment): 100 = one core, so a 6-core server can reach 600. Gate at
80% of the core limit (**480** for 6 cores) and RAM at 90% of `memory_limit_bytes`.

Deploy cycle template (Node 24+ has `fetch` and `WebSocket`; run it from your machine,
never inside the panel container):

```js
// deploy.mjs
// env only: PTERO_URL, PTERO_CLIENT_KEY (ptlc_...), PTERO_SERVER - never commit them
const base = `${process.env.PTERO_URL}/api/client`;
const headers = {
  Authorization: `Bearer ${process.env.PTERO_CLIENT_KEY}`,
  "Content-Type": "application/json",
};
const call = async (path, init = {}) => {
  const res = await fetch(base + path, { ...init, headers });
  if (res.status === 429) throw new Error("panel rate limit; back off");
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status}`);
  return res;
};
const server = `/servers/${process.env.PTERO_SERVER}`;
const power = (signal) =>
  call(`${server}/power`, { method: "POST", body: JSON.stringify({ signal }) });

async function consoleUntil(predicate, timeoutMs = 180_000) {
  const { data } = await (await call(`${server}/websocket`)).json();
  const ws = new WebSocket(data.socket);
  const lines = [];
  let timer;
  const done = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("console timeout")), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ event: "auth", args: [data.token] }));
    ws.onmessage = (msg) => {
      const { event, args } = JSON.parse(msg.data);
      if (event === "auth success") ws.send(JSON.stringify({ event: "send logs", args: [null] }));
      if (event !== "console output") return;
      lines.push(args[0]);
      if (/Exception|Error occurred|Could not load/.test(args[0]))
        reject(new Error(`server error: ${args[0]}`));
      if (predicate(args[0])) resolve(lines);
    };
  }).finally(() => {
    clearTimeout(timer);
    ws.close();
  });
  return done;
}

const deploy = async () => {
  await call(`${server}/backups`, { method: "POST", body: "{}" });     // before
  await power("stop");
  await consoleUntil((l) => /Stopping|stopped/i.test(l)).catch(() => {}); // best effort
  await call(`${server}/files/write?file=/plugins/Imperium/config.yml`, {
    method: "POST",
    body: await (await import("node:fs/promises")).readFile("build/release/config.yml", "utf8"),
  });
  // The plugin jar is binary: upload it with the panel's SFTP details
  // (GET /servers/{id} -> sftp_details) rather than the text write endpoint.
  await power("start");
  await consoleUntil((l) => l.includes("Done ("));
  const res = await (await call(`${server}/resources`)).json();
  const { cpu_absolute, memory_bytes, memory_limit_bytes } = res.attributes.resources;
  if (cpu_absolute > 480 || memory_bytes > 0.9 * memory_limit_bytes)
    throw new Error(`resource gate failed: cpu ${cpu_absolute}, ram ${memory_bytes}`);
  await call(`${server}/command`, {
    method: "POST",
    body: JSON.stringify({ command: "spark profiler start --timeout 60" }),
  });
  await call(`${server}/backups`, { method: "POST", body: "{}" });     // after
};

for (let cycle = 1; cycle <= 3; cycle++) {
  try { await deploy(); process.exit(0); } catch (error) {
    console.error(`deploy cycle ${cycle} failed:`, error.message);
  }
}
// Three failures is a human decision, not another retry: alert and stop.
console.error("deploy failed 3 times: alert a human");
process.exit(1);
```

Policy notes:

- **Max 3 cycles, then a human.** Matches CodeDen's approval philosophy: escalate, don't
  loop. Never retry a failed `restore`.
- Take the post-deploy backup only after the resource gate and the test suite pass.
- `kill` is for a hung server only; it can corrupt worlds. Prefer `stop` and wait.
- The template reads only env; the key must come from CodeDen's existing secret patterns
  or your shell environment, never from a file in the repo, and never into a transcript.
- No panel was accessed and no key was created for this slice. The template is unrun.

## 9. Resource packs

- **pack format**: `pack.mcmeta`'s `pack_format` must match the client version family.
  Verified values are in the version table above. Since snapshot 25w31a (1.21.9+),
  Minecraft reads `min_format`/`max_format` instead of `pack_format`:

  ```json
  { "pack": { "description": "Imperium", "min_format": 97, "max_format": 97 } }
  ```

  Use the format of the *oldest* client you support as the minimum.
- **Lowercase rule**: namespace folders and asset paths are lowercase
  (`assets/imperium/textures/item/ruby.png`). Uppercase letters break texture lookups on
  some clients and case-insensitive filesystems hide the bug until Linux.
- `pack.png` is the icon; keep it square.
- **Forcing the pack from the server** (`server.properties`):
  - `resource-pack=<url>` (https, or a plugin-served endpoint),
  - `resource-pack-sha1=<sha1 of the zip>`,
  - `resource-pack-prompt` (optional JSON text),
  - `require-resource-pack=true` to refuse players who decline.
- For per-player or conditional packs write a small plugin: listen for join, call
  `player.setResourcePack(url, sha1, prompt, force)` and handle
  `PlayerResourcePackStatusEvent` (declined/failed) yourself. Serve the zip from your
  plugin's HTTP endpoint or a static host; don't ship it in the jar if it is big.

## 10. PayNow.gg monetization (external service)

PayNow (paynow.gg) is a Merchant-of-Record webstore for game servers: it hosts the store,
handles tax/fraud/chargebacks and delivers purchases to your server through an official
Minecraft plugin. **CodeDen detects its jars and documents the integration; it never
creates the account, stores API keys or calls the API in this slice.**

### Detected components

Detection matches jars in `plugins/` by the `PayNow` prefix and labels the components by
the words in their file names: `PayNow`, `PayNow GUI`, `PayNow (Velocity)`. The exact jar
file names are **unverified** (the plugin is downloaded from the dashboard and names vary
by release), so nothing pins them. The GUI and Velocity variants are separate jars in the
owner's setup.

### Fees and methods (verified 2026-12-16)

- **120+ payment methods** (paynow.gg).
- Platform fee **2.5–3.5% by plan** (Business 2.5%, Pro 3%, Free 3.5%), **plus** the
  payment-method fee. The brief's flat "2.5%" is only the Business plan rate.
- Plans have monthly sales limits; check `/pricing` before sizing a store.

### Delivery commands

Configured per product under **Deliverable Actions → Command Editor**, or globally. The
command is your server's console command with PayNow's placeholders substituted:

```text
lp user {customer.minecraft.uuid} parent add vip
```

- Use `{customer.minecraft.uuid}`, not the name: names change, UUIDs don't.
- `{customer.*}` is the **recipient**; `{order.customer.*}` is the **buyer**. Using the
  buyer for delivery breaks gifting - someone buys a rank for a friend and it lands on
  themselves.
- One command per line. Pair every grant with its removal on **On Expire** (a revoke runs
  On Expire, not On Refund), so a chargeback doesn't keep the rank.
- Stages (verified): On Purchase, On Renew, On Expire, On Refund, On Chargeback, On Trial
  Started, On Trial Expired. On Purchase does not fire on renewal or trial start.
- **Offline queue**: if the server is disconnected, commands queue and run on reconnect
  (verified). "Execute when online" is a per-command option - leave it off for rank and
  permission changes.
- The plugin only makes outgoing requests: **no inbound port**, so no firewall rule is
  needed for PayNow itself (verified).
- Server token: treat it as a password; reset it if it leaks.

### Product catalog template

**Replace every price with your own.** Nothing here is a default: the table is a shape, not
the owner's prices, and no code should hardcode them.

| Product | Billing | Placeholder price | Deliverable (example) |
|---|---|---|---|
| VIP rank | monthly subscription | `$x.xx` | `lp user {customer.minecraft.uuid} parent add vip` |
| Elite / Hero | monthly subscription | `$x.xx` | rank group + `/kit` permission |
| Legend rank | monthly subscription | `$x.xx` | top group + cosmetic tag |
| Token pack | one-time | `$x.xx` | `tokens give {customer.minecraft.uuid} 100` |
| Gem pack | one-time | `$x.xx` | gems ledger credit |
| Crate key | one-time | `$x.xx` | `crates key give ...` |
| Cosmetic | one-time | `$x.xx` | cosmetic unlock, no stats |
| Bundle (rank + keys) | one-time | `$x.xx` | several commands, one per line |
| Event-limited item | one-time | `$x.xx` | seasonal cosmetic |
| Gang upgrade | one-time | `$x.xx` | gang bank/member cap |
| Plot upgrade | one-time | `$x.xx` | plot size/permission |

Ranks go VIP → Legend in tiers; monthly subscriptions renew and must remove the perk On
Expire. Keep a `products.yml` in your plugin mapping product ids to grants instead of
hardcoding prices in Java.

### Store surfaces

| Surface | Notes |
|---|---|
| Hosted storefront | PayNow hosts the store (custom domain on paid plans) |
| Subscriptions | Renewals, retries, dunning; grant/remove On Renew/On Expire |
| Gift cards | Sold and redeemed; Management API can issue them (§below) |
| Coupons | Discount codes; use the test environment to test them |
| Gifting | Buyer ≠ recipient: deliver to `{customer.*}` |
| Webhooks | Payment/order events for your own tooling |

### Management API (documented integration pattern)

The Management API (`https://api.paynow.gg`, OpenAPI published by PayNow) has Orders,
Subscriptions, Gift Cards, Coupons, Customers, Products and more. Pattern only:

```ts
// Read orders/subscriptions, or issue a gift card, from an owner-run tool.
// The exact paths are in PayNow's Management API reference; never in this repo.
const base = process.env.PAYNOW_API_BASE_URL ?? "https://api.paynow.gg";
const apiKey = process.env.PAYNOW_API_KEY; // secret storage only, never a file in the repo
const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };

export async function readOrders(storeId: string) {
  const res = await fetch(`${base}/v1/stores/${storeId}/orders`, { headers });
  if (!res.ok) throw new Error(`PayNow orders: ${res.status}`);
  return res.json();
}
```

Rules: credentials only from env or CodeDen's existing secret patterns; never in the
repo, a config file, or a transcript; use the test environment (`*.canary.pn-builds.xyz`)
for development; CodeDen makes no API call in this slice.

### Testing without a sandbox

The verified method is PayNow's **test environment**: a separate dashboard/API/checkout
with documented test cards (`4242 4242 4242 4242` succeeds, `4000 0000 0000 0002`
declines, chargeback and 3DS cards exist), and no real money. The brief's "100% coupon"
method is **unverified** - if you try it, do it in the test environment, never on a live
store.

## 11. Mineflayer autonomous testing

Bots are **project artifacts**, not something CodeDen runs by default: templates an agent
scaffolds in your repo, which you run on the dev/CI machine. Never run bots on the panel
container - they compete with the server for the CPU and RAM the test is measuring - and
only ever against the owner's own server. Driving bots against someone else's server
violates its rules (and usually the platform's terms).

### Version gap (verified)

- Mineflayer **4.39.1** supports Minecraft 1.8 to **26.1** (its README).
- The server runs 26.3/26.4, so the bot is an **older client**.
- 26.2/26.3/26.4 support is in **open, unmerged PRs** (#4192, #4206/#4245,
  #4261/#4263): don't assume it is merged.
- The bridge is **ViaVersion + ViaBackwards** on the server: ViaBackwards allows older
  clients on newer servers and requires ViaVersion. ViaVersion alone is for newer
  clients on older servers.
- Pin mineflayer in the test project and record the version in the report: an upgrade can
  change physics and break movement assertions.

### Auth and safety

- Offline test bots: `createBot({ host, port, username: "testbot", auth: "offline" })`.
  Mineflayer's API docs document omitting password/tokens to connect offline (`auth` is
  listed as `mojang`/`microsoft`); the `offline` value comes from the underlying
  minecraft-protocol.
- A dedicated test username, opped only on a test server. Never real player credentials
  in the repo; read host/port/user from env.
- No bot was run against any real server in this slice.

### Harness template

```js
// test/bot-smoke.mjs - npm i mineflayer
import { createBot } from "mineflayer";

const bot = createBot({
  host: process.env.MC_HOST ?? "127.0.0.1",
  port: Number(process.env.MC_PORT ?? 25565),
  username: process.env.MC_USER ?? "testbot",
  auth: "offline",
  version: process.env.MC_VERSION ?? false, // false: guess the server's version
});

const failures = [];
const fail = (name, error) => failures.push(`${name}: ${error.message}`);
const timeout = (ms, what) =>
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms));
// Event-waits for readiness (never a fixed sleep); sleeps only pace actions.
const once = (event, ms = 30_000) =>
  Promise.race([new Promise((resolve) => bot.once(event, resolve)), timeout(ms, event)]);

await once("spawn");
bot.chat("/login test"); // only on a server with an auth plugin in dev mode

// A kick is a FAIL, not flake: capture the reason as evidence.
const kicked = new Promise((_, reject) =>
  bot.once("kicked", (reason) => reject(new Error(`kicked: ${reason}`))),
);

async function run(name, fn) {
  try {
    await Promise.race([fn(), kicked]);
    console.log(`PASS ${name}`);
  } catch (error) {
    fail(name, error);
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

await run("commands", async () => {
  bot.chat("/balance");
  const msg = await Promise.race([
    new Promise((resolve) => bot.once("messagestr", resolve)),
    timeout(10_000, "balance reply"),
  ]);
  if (!/\d/.test(msg)) throw new Error(`unexpected reply: ${msg}`);
});

await run("gui opens", async () => {
  bot.chat("/menu");
  await Promise.race([
    new Promise((resolve) => bot.once("windowOpen", resolve)),
    timeout(10_000, "windowOpen"),
  ]);
});

// The most critical test: 30s of legitimate activity must not trigger the anti-cheat.
await run("anti-cheat false positive", async () => {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    bot.setControlState("forward", true);
    bot.setControlState("sprint", true);
    if (Date.now() % 2_000 < 1_000) bot.setControlState("jump", true);
    await new Promise((resolve) => setTimeout(resolve, 250)); // pace, not readiness
  }
  bot.setControlState("forward", false);
  bot.setControlState("sprint", false);
  bot.setControlState("jump", false);
});

// Performance: 15 bots together (supersedes the brief's 10 on 4 cores), then read
// /spark on the server console.
if (process.env.MC_BOTS) {
  // Launch process.env.MC_BOTS (15) copies of this script, then run on the server:
  //   /spark profiler start --timeout 60   (stop after the bots are connected)
}

bot.quit();
process.exit(failures.length ? 1 : 0);
```

### Test matrix

| Test | Bot action | Pass condition |
|---|---|---|
| Login | connect | `spawn` within 30 s |
| Commands | `/balance`, `/home`, ... | expected reply, no `Unknown command` |
| GUIs | open a menu | `windowOpen` with the expected slot count |
| Economy | pay/withdraw flow | balance changes by exactly the amount |
| Protection | place/break in a protected region | denied message, block unchanged |
| Moderation | staff warns/mutes from console | bot sees the message; a temp ban expires |
| Chat | send and receive | own message echoed once, channel format correct |
| Prison core loop | mine a block, `/sell`, `/balance`, rank up | balance rises by the sell value, rank changes at the threshold |
| Legal | behavior points, a record, arrest (needs a **warden bot**), parole | record persists across restart, sentence counts down |
| Gangs | create, deposit, read the leaderboard | gang bank and leaderboard update |
| Store GUI | open the store menu, click an item, verify the grant | GUI opens, grant happens exactly once (test-environment purchase or admin grant) |
| Seasons | `/season`, reset-vault preview | current season shown, carry-over rules listed and applied |
| **Anti-cheat false positive** | 30 s of walking, jumping, sprinting, attacking, placing | **never kicked**; any kick is a FAIL |
| Performance | **15 bots** together on 6 cores + `/spark profiler start --timeout 60` | CPU < 80% of the 6-core cap (480), RAM < 90%, TPS stable, no error in the report window |

An anti-cheat kick is the highest-severity failure: attach the bot's action log and the
server's kick reason, and treat it like a production false positive.

Performance note: 15 bots on 6 cores **supersedes** the brief's 10 bots on 4 cores.
Measure with the same resource gates as a deploy (§8) and the same max-3-retry rule: a
failed performance run is retried at most 3 times, then a human decides. Bots run on the
dev/CI machine, so also watch the bot process's own CPU: past ~2 bots per core the
harness can be the bottleneck, not the server.

### MineflayerTestbench

`se-fbk/MineflayerTestbench` ("Scripts to use Mineflayer for testing Minecraft") is a
third-party HTTP wrapper around bot scripts. It is an **external tool**: CodeDen documents
the option and does not bundle it. There is no npm package (verified), so pin a commit and
review it before running it.

## 12. Operations appendix: community, server lists and marketing

**Operating guidance for the server owner. CodeDen detects nothing here**: no code, no
probes, no automation in this slice. Numbers that could not be verified are omitted
rather than quoted.

### Discord structure

- Categories: INFORMATION (#rules, #announcements, #server-status), COMMUNITY (#general,
  #suggestions, #memes), GAMEPLAY (#events, #gang-wars, #trades), SUPPORT (#help,
  #bug-reports, #appeals), STORE (#store, #purchases, #vote), STAFF (#staff-chat,
  #mod-logs, #tickets).
- Roles: Owner, Admin, Warden, Helper, Builder, Player, VIP tiers, muted, jailed. Keep
  staff roles few and documented.
- In-game permissions stay in LuckPerms; Discord roles are community-only. Sync one way
  (game -> Discord embed), never let Discord be the source of truth for in-game access.
- Moderation sync: a webhook posts punishment embeds to #mod-logs; appeals go through
  #appeals and are decided in game.

### Bot command surfaces

| Command | Surface |
|---|---|
| `/vote` / `!vote` | voting links and the next-reward countdown |
| `/event` / `!event` | announce an event (staff only) |
| `/giveaway` / `!giveaway` | start/end a giveaway with reaction entry |
| `/leaderboard` / `!leaderboard` | top balances, legions or season points |
| `/store` / `!store` | store link |
| `/status` / `!status` | server status (`play.romanica.net`) |
| `/wiki` / `!wiki` | wiki link |
| `/join` / `!join` | how to join (Java + Bedrock) |
| `/client` / `!client` | the RomanicaClient download |
| `/moderation` | warn/mute/kick with an in-game sync (staff only) |
| `/link` | link a Minecraft account to Discord with a one-time code |

Both prefixes reach the same handlers (`!` is the chat prefix, `/` the slash command).
The bot is a convenience; the game remains authoritative. These commands are
`romanica-backend` project code: when that project is open in CodeDen, its existing
session patterns apply.

### Server-list submission and voting rewards

- Submit with a banner, a short description and the version, and keep the listing current
  (a season reset usually changes it).
- At least 8 lists is the plan's target. Which lists is the owner's choice - the real
  list lives in the vote plugin's config. Examples people commonly use: Planet
  Minecraft, TopG, Minecraft-Server-List, MinecraftServers.org, ServerPact, Minecraft-MP
  and the vote sites already wired into `/vote`. **None of these was verified in this
  slice**, and each site's rules and acceptance criteria differ - read them before
  submitting.
- Voting links live in `/vote` and #vote. A vote runs a reward command (crate key,
  tokens) and is deduplicated per site, per UUID and per IP with a cooldown - otherwise
  voters farm it.
- Vote rewards are a retention loop, not revenue: cap them.

### Content angles

- The legal system is the differentiator: trials, wardens, parole, records. Show a
  courtroom scene, not a feature list.
- Season resets and gang wars are recurring beats; a 14-day countdown gives people a
  reason to return.
- Build tours, patch notes, short KOTH clips and "what happened in court" recaps.

### Season-reset 14-day timeline

| Day | What |
|---|---|
| D-14 | Announce the end date and the carry-over rules; pin them |
| D-10 | Publish balance changes and the next season's theme |
| D-7 | Double XP / finale events; open feedback |
| D-5 | Take a backup, rehearse the archive on a staging copy |
| D-3 | Final events, settle gang wars, freeze the store for season-only items |
| D-1 | Maintenance window, final archive, announce the restart time |
| D0 | Reset, restart, launch event, welcome-back rewards |
| D+1 | Hotfix window, watch the console, post the season recap |
| D+3 | Feedback poll; write the lessons into the next season's plan |

Declining-niche statistics (a "-12.3% MoM" style number) are **omitted**: no primary
source could be checked for them, and a made-up number is worse than none.

### 12.6 Website surface and known gaps

`romanica-frontend` is a Cloudflare Worker (Wrangler detection, §15.1). Sections:

| Section | Route | Status |
|---|---|---|
| Home | `/` | exists |
| Wiki | `/wiki` | exists; 15 pages planned (12.9) |
| Store | `/store` | exists; GUI fix is P0 (12.10) |
| News | `/news` | exists, with an RSS feed |
| Client | `/client` | exists; downloads `RomanicaClient` |
| API | `/api` docs | exists |
| Help | `/help` | **known gap: 404** |
| Guide | `/guide` | **known gap: 404** |
| Getting started | `/wiki/getting-started` | **docs gap: no Java setup detail, no Bedrock joining instructions** |

The gaps are owner-reported (unverified from here). The getting-started gap matters most:
a new player needs Java 25 for 26.x, the server address `play.romanica.net`, and - for
Bedrock - the Geyser port (UDP 19132 by default) with no Java account.

Documented project checks (run in the frontend repo, not CodeDen features):

```bash
curl -fsS https://<site>/sitemap.xml | grep -q "<urlset"
curl -fsS https://<site>/news/rss.xml | grep -q "<rss"
curl -fsS -o /dev/null -w "%{http_code}" https://<site>/help   # expect 200, currently 404
```

### 12.7 The $0 constraint

Every layer is free-tier except hosting and the domain. Verified limits:

| Layer | Plan | Limit (verified 2026-12-16) |
|---|---|---|
| Cloudflare Workers | Free | **100,000 requests/day**, 10 ms CPU/request, 128 MB, 50 subrequests, 100 Workers |
| Cloudflare DNS | Free | Free plan; exact limits **unverified** |
| Cloudflare Email Routing | Free | **200 routing rules/domain, 200 destination addresses/account**, 25 MiB inbound |
| GitHub | Free | Free plan; Actions minutes depend on the plan (**unverified** here) |
| PayNow | **Free** | **3.5% + method fee**, up to **$2,000/month** in sales |
| Discord, YouTube, TikTok, Reddit | Free | The platforms are free; their own rules apply |
| Server lists | Free submission | Rules vary per list (unverified) |
| Birdflop hosting + domain | **Paid** | The only spend; the owner's ~$25/mo is an **estimate, unverified** |

**Important correction:** the brief's "$2.5% per transaction, no monthly fee" describes
PayNow's **Business** plan ($39.99/mo). At $0 the store is on the **Free** plan: 3.5% +
payment-method fee and a $2,000/month sales cap. The 2.5% figure only applies if you
accept a monthly cost (which breaks the $0 constraint).

Cannot-do under $0: paid ads, paid server-list placements, paid influencer promotions,
paid analytics, paid design or music tools. Workarounds: organic content, community
events, open-source assets, cross-promotion with other servers.

### 12.8 Revenue math (rough planning model)

A planning model with stated assumptions - **not a promise or a projection**.

```
net per sale  = price × (1 − paynow fee)            // method fee ignored: it lowers net
sales needed  = ceil(monthly cost / net per sale)

@ $4.99, 2.5%: net 4.86 → ceil(25 / 4.86) = 6 sales/month to break even
@ $4.99, 3.5%: net 4.82 → ceil(25 / 4.82) = 6 sales/month
```

Assumptions: ~$25/month hosting+domain (owner estimate, unverified), no payment-method
fee, no chargebacks, no refunds, no other costs. Six sales only just covers it; the
payment-method fee moves break-even up.

Funnel gap (all inputs owner estimates or assumptions):

| Stage | Value | Assumption |
|---|---|---|
| Discord members | **~71** (owner estimate, unverified) | - |
| Monthly active | 20% of members | assumption |
| Buyers | 5% of active | assumption |
| Sales/month | 0.71 | - |
| Break-even needs | 6 | above |

The gap is roughly 5-6 sales/month at those assumptions: either grow the top of the
funnel (members, players) or raise the conversion, and measure before optimising.

### 12.9 Marketing plan (owner-operated; CodeDen detects nothing here)

**Wiki SEO pages (15, about 1-3h each):**

| Page | Search intent |
|---|---|
| Getting started | "how to join a Minecraft prison server", Java + Bedrock |
| Ranks | "prison server ranks" |
| Prestige | "prestige prison server" |
| Mines | "prison mines" |
| Enchants | "best prison enchants" - show EV math |
| Economy | "prison economy" / sell prices |
| Crates | "prison crate keys" |
| Auction | "auction house Minecraft" |
| Legions | "Minecraft gangs" (Legions is the Romanica name) |
| PvP | "prison PvP" |
| Colosseum | "Minecraft PvP arena" |
| Commands | "prison server commands" |
| FAQ | long-tail questions |
| Tips | "prison server tips" |
| Vote & store | "vote rewards" / "store" |

The **enchants EV pattern**: `EV = Σ p(outcome) × value(outcome) − price`. A negative-EV
enchant is a currency sink, a positive one a faucet; decide which each is on purpose and
show the table on the page.

**Video cadence (guidance):**

| When | What |
|---|---|
| Weekly | 1 long video (update, devlog or event recap) |
| Weekly | 3 shorts/clips (KOTH, court, gang war) |
| Weekly | cross-post 1 clip to TikTok |
| Monthly | season recap and roadmap |

**Reddit targets:** r/admincraft, r/minecraftserver, r/Minecraft and similar. Read each
subreddit's self-promotion rules first - unsolicited ads get removed and banned.

**Discord funnel:** join → rules → #vote/#events → play → store. Weekly event schedule
(example): Monday drop party, Wednesday KOTH, Friday legion war, Saturday boss, Sunday
payday. The bot command set is in 12.2.

**Affiliate / cross-promo at $0:** partner with similar servers for cross-promotion,
creator codes and community collabs instead of paid placements; track codes per partner.

### 12.10 Development priorities and the 90-day plan

**P0 - store GUI fix verification path.** The debug happens in `RomanicaPlugin` when it
is open in CodeDen; the flow to verify is:

1. Open `/store` in game; the GUI opens with the products.
2. Click a product; the confirmation/checkout link opens.
3. Complete the purchase. The documented no-cost way is PayNow's **test environment**
   (the owner's "100% coupon" method is **unverified**).
4. `romanica-backend` receives `/api/webhooks/paynow`, verifies the signature and queues
   the delivery command.
5. The command runs in the server console; the grant appears in game.
6. Check the PayNow order timeline: command executed means game-side; not executed means
   PayNow-side.

The existing test-store Mineflayer pattern from part 3 can drive steps 1-2 and assert the
grant.

Then:

| Priority | Work | Notes |
|---|---|---|
| P0 | Store GUI verification | above |
| P1 | Wiki: 15 pages | 1-3h each |
| P1 | Mines 26-100 | script-generated configs + a Mineflayer test per mine |
| P2 | Prestige tiers and eras | content |
| P2 | Faction story (3-5 factions) | chapters gated by rank |
| P2 | Website store completeness | frontend |
| P3 | Cloudflare Email Routing | support@/store@ forwards: MX + TXT (SPF/DKIM) in the Cloudflare dashboard; no account automation |

**90-day plan (13 weeks, focus → result):**

| Week | Focus | Result |
|---|---|---|
| 1 | Wiki pages 1-5 + sitemap | indexed pages |
| 2 | Wiki pages 6-10 | indexed pages |
| 3 | Wiki pages 11-15 + /help + /guide | no 404s |
| 4 | Store GUI fix + verification | checkout→delivery proven |
| 5 | Mines 26-50 generator | configs + per-mine test |
| 6 | Mines 51-75 | configs + per-mine test |
| 7 | Mines 76-100 | configs + per-mine test |
| 8 | Prestige tiers and eras | content |
| 9 | Faction story | 3-5 factions, chapters |
| 10 | Discord funnel + 8 server lists + vote loop | acquisition running |
| 11 | Website store + Email Routing | complete surface |
| 12 | Season prep + docs refresh | launch-ready |
| 13 | Launch event + review | retro and next plan |

**Today (owner plan, in priority order):** verify the store GUI path (12.10 P0), publish
`/help` and `/guide` instead of 404s, add Java + Bedrock setup to getting-started, then the
first wiki pages. The 90-day table above is the owner's plan, not a commitment CodeDen
tracks.

### 12.11 EULA compliance: both texts, and the owner's operating rule

*Not legal advice.* This section presents two separate things honestly: what Mojang's
published guidelines say, and the rule the owner has chosen to operate by. They are not
the same, and the second does not replace the first.

**Mojang's text (unverified in this session).** minecraft.net timed out again, so no
guideline quote could be checked today. The published EULA and Commercial Usage
Guidelines apply, and the test commonly summarised from them is: a purchase must not
give a **competitive advantage**, and must not **ruin others' experience**. Cosmetics are
clearly allowed; capes and cape-like items are prohibited (owner's brief; verify). Check
the current text at minecraft.net before relying on any row here.

**The owner's operating rule (chosen 2026-12-16, and what this project actually
follows):** every purchasable item MUST also be **earnable through gameplay, just
slower** - convenience, not exclusivity. Nothing purchasable may be gameplay-impossible
for a free player. This is a *grey-zone mitigation*, not a Mojang safe harbour: it
reduces the risk that a store looks like pay-to-win, but it cannot eliminate it.

**Owner-accepted risk, stated plainly:** a Mojang takedown request, a server-list
delisting or a payment-processor review can happen to any server selling gameplay-advantage
items. The owner accepts that risk by choosing this model. CodeDen documents it and gives
no legal advice.

Superseded: the earlier "rank progression is never purchasable / cosmetics only" rule is
**superseded by the owner's 2026-12-16 OP Prison decision**. It is kept here as history,
not as the current rule.

Tier audit against the operating rule:

| Tier | Examples | Mojang test | Under earnable-slower rule |
|---|---|---|---|
| 5 Cosmetics | pets, particles, tags, skins | clearly allowed | allowed (no gameplay effect) |
| 5 One-time ranks | cosmetic rank / tag | allowed if cosmetic only | allowed; earnable rank path must exist |
| 1 Enchants | Auto-Sell, Nuke, Fortune+ | **grey**: gameplay power | grey, acceptable only if the same enchant is earnable (slower) |
| 2 Auto-miners / drones | offline production | **grey**: power/income | grey, acceptable only if earnable (slower) |
| 3 Multipliers / boosters | 2x/5x/10x sell, rank-up | **grey**: power | grey, acceptable only if earnable (slower) |
| 3 Token / gem packs | Auctoritas / Civitas | **grey** if they gate power | grey, acceptable only if the currency is earnable |
| 4 QoL | backpacks, homes, kit slots | usually allowed | allowed, cap it |
| 6 Subscriptions | monthly ranks, auto-miner, full OP | **grey**: recurring power | grey under the same rule |
| 7 Event-limited | season exclusives | **grey** if power | grey; a free-earn path in-season is required |
| Capes / cape-like | - | **prohibited** | prohibited regardless |

Audit template per product:

| Product | Grants | Free earn path | Earnable-slower? | Verdict |
|---|---|---|---|---|
| ... | ... | (command/play time) | yes/no | allowed / grey-acceptable / prohibited |

The rule is only met when the "Free earn path" column is filled in for every grey-zone
row. A product with no free path is a policy violation, not a grey area.

### 12.12 Retention

Scaffoldable pattern for a retention tracker plugin:

```sql
-- SQLite: one row per player's first join, one per active day.
CREATE TABLE player_first_join (uuid TEXT PRIMARY KEY, first_seen INTEGER NOT NULL);
CREATE TABLE player_activity (uuid TEXT NOT NULL, day TEXT NOT NULL,
  PRIMARY KEY (uuid, day)); -- day = YYYY-MM-DD
```

```java
// D1/D7/D30: of the players who first joined N days ago, how many played today?
public double retention(int days) {
  long cohort = db.count("""
    SELECT COUNT(*) FROM player_first_join
    WHERE date(first_seen, 'unixepoch') = date('now', ?)""", "-" + days + " days");
  long retained = db.count("""
    SELECT COUNT(DISTINCT a.uuid) FROM player_activity a
    JOIN player_first_join f USING (uuid)
    WHERE date(f.first_seen, 'unixepoch') = date('now', ?)
      AND a.day = date('now')""", "-" + days + " days");
  return cohort == 0 ? 0 : (double) retained / cohort;
}
```

`/retention` prints D1/D7/D30 and the targets. Record activity on join (one upsert).

Targets - **owner targets, not measured facts**: D1 > 40%, D7 > 20%, D30 > 10%, average
session > 30 minutes.

Weekly actions: be present in game and Discord, run the fixed event schedule, post a
"What's New", award a Player of the Week, close the suggestions loop, and check economy
balance (leaderboard concentration: if one player holds most of the money, the faucets
are too open).

### 12.13 Onboarding (first 30 minutes)

| Step | Risk | Fix pattern |
|---|---|---|
| Spawn | griefed or confusing | WorldGuard spawn protection + a clear sign |
| `/help` goal | nobody reads help | point `/help` at one next goal, not a wall of text |
| Mine I | first mine empty or ugly | starter mine with a full palette and a fast refill |
| Sell | doesn't know `/sell` | tutorial quest step with a sidebar hint |
| Balance | invisible reward | chat + scoreboard feedback on every sale |
| Rank-up dopamine | first rank costs too much | free first rank-up (friction removal) |
| Social | plays alone | auto-suggest `/legion` and an event within 10 min |
| Store | pushed too early | a soft link after the first rank-up, never on join |

Patterns: a tutorial quest chain (`YourEvents`), `/kit start` welcome kit, and a
`PrisonCore` rank-up hook that announces the first promotion.

### 12.14 Revenue dashboard (pattern)

A Worker endpoint that aggregates the PayNow Management API:

```ts
// GET /api/dashboard/revenue - owner only (Cloudflare Access or a bearer token).
// Secrets: PAYNOW_API_KEY, PAYNOW_STORE_ID; HOSTING_COST_USD is a plain var.
export interface Revenue {
  monthRevenue: number; hostingCost: number; net: number;
  activeSubs: number; mrr: number; aov: number; topProduct: string;
}
// Fetch orders, subscriptions and customers from the Management API
// (exact paths in PayNow's reference), then:
// monthRevenue = sum(paid orders this month)
// aov          = monthRevenue / paidOrders
// mrr          = sum(active subscriptions' monthly value)
// net          = monthRevenue - env.HOSTING_COST_USD
```

Keep the credentials in `env` secrets only. Breakeven is a rough model:
`ceil(26 / 4.86) = 6` sales/month at $4.99 and 2.5% (the Business plan; at the Free
plan's 3.5% it is still 6), assuming $26 hosting, no method fee and no refunds. The
competitor figures in the brief (e.g. "TalonMC online counts") are **omitted**: online
counts are volatile and could not be verified.

### 12.15 Reliability

| Failure | Symptom | Mitigation |
|---|---|---|
| OOM kill | container restarts with no plugin error | `-Xmx` ≈ 90% of allocation, resources polling, alert |
| Plugin crash | stack trace, server may keep running | catch per listener, log with context, isolate optional features, disable after repeated failures |
| Disk full | worlds/logs stop writing | prune logs and block-log older than **7 days**, rotate backups, alert at 85% |
| Network blip | players disconnect | Velocity reconnect, bounded timeouts, transactional DB writes |
| Scheduled restart | players surprised | announce a countdown at 10m/5m/1m and on restart |

Monitoring pattern: poll `/resources` every 30 s and post to a Discord webhook when RAM
> 90%, when the server has been offline > 2 min, and when it comes back. It runs on the
owner's PC or a Worker; **CodeDen hosts nothing**.

### 12.16 Content treadmill

| Content | Cadence |
|---|---|
| New mine | every 2 weeks (script-generated config + Mineflayer test) |
| New enchant | monthly |
| Event | every season |
| Faction chapter | monthly |
| Cosmetic | every 2 weeks |
| Wiki page | every 2 weeks |
| Video | weekly (12.9) |

The loop: generate the config with the part-3 generator pattern → run the per-mine
Mineflayer test → review → ship. Never hand-edit 75 mines.

**Reading list - PrisonTeam/Prison** (GPL v3, open source): useful for its mine config
format, rank formula, prestige, backpacks and refill ideas. Read it as a reference; Romanica
stays custom. Its current build targets **Spigot 1.13.2 and Java 8** (master and bleeding,
verified), so the brief's claim that it supports 26.3 is **unverified and contradicted** by
the repository - there is no 26.x branch at check time.

### 12.17 Positioning (OP Prison pivot, 2026-12-16)

**Owner decision:** Romanica is positioned as **OP Prison**. This supersedes the earlier
anti-P2W / classic-prison framing (kept above as history, marked superseded), and the
store is now the revenue engine.

| Row | Direction |
|---|---|
| Category | Say "**OP Prison**" plainly in the title and the short description - it is what players search for |
| Store | The OP catalog (12.18) is the monetization; link it from spawn, `/store` and Discord |
| God Bundle anchor | A named high anchor (placeholder $299.99) makes mid bundles and the subscription look small; anchoring is a pricing heuristic, test it |
| Subscription-first | Lead with the monthly value (Full OP Monthly, placeholder $49.99) to smooth revenue; one-off products are the upsell |
| OP content angles | "bundle breaks the server", "auto-miner overnight", "free vs OP" comparisons |
| Tagline | Refresh for OP, e.g. "Romanica - OP Prison: rise from the mines to the Legions" (guidance) |
| Competitors | No precise online counts: they are volatile and unverifiable. Compare qualitatively only |

### 12.18 OP store catalog (template - placeholder prices, owner-tunable)

**Every price is a placeholder.** The two anchors the owner named - God Bundle
$299.99 and Full OP Monthly $49.99/mo - are placeholders to tune too. No price belongs in
code: the store is the source of truth and the plugin reads product ids. Delivery
commands are placeholder strings for this template only.

**Tier 1 - Pickaxe enchants (PayNow products):**

| Product | Placeholder delivery |
|---|---|
| Auto-Sell | `imperium enchant give {customer.minecraft.uuid} auto-sell 1` |
| Multi-Mine I / II / III | `imperium enchant give {customer.minecraft.uuid} multi-mine <n>` |
| Nuke | `imperium enchant give {customer.minecraft.uuid} nuke 1` |
| Black Hole | `imperium enchant give {customer.minecraft.uuid} black-hole 1` |
| Meteor | `imperium enchant give {customer.minecraft.uuid} meteor 1` |
| Airstrike | `imperium enchant give {customer.minecraft.uuid} airstrike 1` |
| Fortune+ I / II / III | `imperium enchant give {customer.minecraft.uuid} fortune-plus <n>` |
| Explosive Mining | `imperium enchant give {customer.minecraft.uuid} explosive-mining 1` |
| Speed+ I / II / III | `imperium enchant give {customer.minecraft.uuid} speed-plus <n>` |
| Combo | `imperium enchant give {customer.minecraft.uuid} combo 1` |
| Auctoritas Surge | `imperium enchant give {customer.minecraft.uuid} auctoritas-surge 1` |
| Denarius Surge | `imperium enchant give {customer.minecraft.uuid} denarius-surge 1` |
| Miner / Grinder / Tycoon bundles | one command per included enchant |
| **God Bundle (anchor)** | $299.99 placeholder; every Tier 1 enchant, expanded server-side |

**Tier 2 - Auto-miners and drones:**

| Product | Placeholder delivery |
|---|---|
| Auto-Miner Basic / Advanced / Elite (Elite: offline mining) | `imperium automine give {customer.minecraft.uuid} <tier>` |
| Drone Basic / Advanced / Elite | `imperium drone give {customer.minecraft.uuid} <tier>` |
| Auto-Miner + Drone bundle | both |

**Tier 3 - Multipliers and boosters:**

| Product | Placeholder delivery |
|---|---|
| Sell multiplier 2x / 5x / 10x (24h) | `imperium booster sell <n> 24h` |
| Rank-up booster | `imperium booster rankup 1` |
| Prestige booster | `imperium booster prestige 1` |
| Rebirth booster | `imperium booster rebirth 1` |
| Token pack (Auctoritas) | `imperium tokens give {customer.minecraft.uuid} <n>` |
| Gem pack (Civitas) | `imperium gems give {customer.minecraft.uuid} <n>` |

**Tier 4 - Quality of life:** backpack sizes, kit slots, plot/legion upgrades,
teleport-cooldown removal, extra homes.

**Tier 5 - Cosmetics:** Roman-themed pets, particles, name tags, pickaxe skins, and
one-time cosmetic ranks (the part-3 rows, unchanged).

**Tier 6 - Subscriptions:** monthly ranks, Auto-Miner Monthly, and the **Full OP Monthly**
anchor at $49.99/mo (placeholder).

**Tier 7 - Event-limited:** season-exclusive enchant/pet/tag, season-reset booster,
flash-mine key.

Template rules: every grey product needs a free earn path (12.11); the GUI shows owned
state (12.19); bundles expand server-side, never from the client; grants are idempotent
by order id.

### 12.19 OP code work rows

| Work | What | Size (owner estimate) |
|---|---|---|
| YourPickaxe +18 OP enchant classes | each enchant a class with a level curve and config | L |
| PrisonCore auto-miner/drone entity systems | entities, offline production, caps and audit | L |
| Economy multipliers/boosters | timed multipliers, stacking rules, ledger entries | M |
| GUIs: store catalog + bundles + owned state | holder-pattern menus, product ids, owned flags | M |
| Events: flash-mine key + season-limited items | event keys and limited grants | S |
| Seasons: season-limited OP items | season gating and carry-over | S |

The sizes are **planning placeholders**, not the owner's numbers: replace them with the
owner's estimates. Nothing here is implemented in CodeDen.

### 12.20 Revenue scenarios (labelled projections)

Rough planning model, **not a forecast**. Assumptions: ~71 Discord members (owner
estimate, unverified), PayNow **Free** plan 3.5% + method fee ignored, $26/mo hosting, no
refunds or chargebacks, and the buyer counts below are pure assumptions.

| Scenario | Buyers/mo | AOV | Subscriptions | Gross | Fee 3.5% | Net after hosting |
|---|---|---|---|---|---|---|
| Classic (cosmetics) | 4 | $8 | 0 | $32 | $1.12 | $4.88 |
| OP store | 8 | $25 | 0 | $200 | $7.00 | $167.00 |
| OP + subscriptions | 10 | $30 | 12 × $9.99 = $119.88 | $419.88 | $14.70 | $379.18 |

The point is the shape, not the numbers: subscription revenue dominates, and the OP
catalog raises AOV. Replace every input with measured data before spending against it.

### 12.21 The 5-hour plan

| Window | Focus | Result |
|---|---|---|
| 0:00-0:30 | Store GUI P0 verification (12.10) | checkout → webhook → delivery proven |
| 0:30-1:30 | First 15 OP products | products live with placeholder commands |
| 1:30-2:15 | Bundles and anchors | Miner/Grinder/Tycoon + God Bundle |
| 2:15-3:15 | Coupon/test flow | a test-environment purchase verified (the 100% coupon path is unverified) |
| 3:15-4:15 | Wiki and server-list updates | pages and listings refreshed |
| 4:15-5:00 | Verification and rollback notes | everything checked, rollback recorded |

## 13. Security

- **Velocity forwarding secret**: proxy `forwarding.secret` ↔
  `config/paper-global.yml` `proxies.velocity.secret`, `enabled: true`, and
  `online-mode` matching. Never commit either file; `.gitignore` them, inject from env or
  secret storage. Rotate on leak. Mismatch = players can't join (or worse, spoofing if you
  fall back to legacy forwarding).
- **online-mode**: proxy `online-mode=true`; backends `online-mode=false` **only** when
  unreachable except through the proxy. A backend exposed to the internet with
  offline-mode is an account-impersonation hole.
- **Floodgate**: Bedrock players authenticate through Floodgate (`auth-type: floodgate`
  in Geyser's config, per GeyserMC docs). The Floodgate key (`key.pem`) is shared between
  proxy and backends; treat it as a secret. Never set `auth-type: offline` on a public
  server.
- **Firewall**: public 25565/TCP to the proxy only (and 19132/UDP if Geyser is public).
  Backend servers listen on a private interface. RCON (25575) never public. Whitelist
  the proxy's address at the backend.
- **Plugins are code**: install from the projects' official download pages, not random
  jars; keep backups before updating.
- **WorldGuard**: default-deny regions (`/rg flag __global__ build deny`) plus explicit
  allow regions beats per-player trust.
- **Secrets in a repo**: `server.properties` has no secret by default, but RCON
  passwords, DB credentials and the forwarding secret must not be committed. Use a
  `.env` (gitignored) or your host's secret manager.

## 14. What CodeDen detects, runs and shows

### Detection (this repository)

`apps/server/src/services/toolchains/minecraft.ts` probes, with bounded timeouts and a
per-folder cache (refreshed only when asked):

- `java -version` (major parsed) from the `java` on PATH;
- Gradle wrapper files and the distribution version from
  `gradle/wrapper/gradle-wrapper.properties`;
- `plugin.yml`/`paper-plugin.yml` api-version (under `src/main/resources`);
- server-dir markers: `server.properties`, `purpur.yml`, `config/paper-global.yml`,
  `config/paper-world-defaults.yml`, `plugins/` with known plugin jars;
- `docker --version`.

It returns the contract type `MinecraftToolchainReport`
(`packages/contracts/src/toolchain.ts`), never throws on a missing tool, and never
downloads or launches anything.

### Settings surface

Settings → **Minecraft toolchain** lists the projects and shows each report as chips
(JDK major, Gradle wrapper, plugin api-version, server dir, Docker) plus the named
reasons, with guidance text. There are no install buttons: installing a JDK or Gradle is
yours to do.

### Check execution

A `check.run` command that starts with `./gradlew` (or `gradlew`) is resolved before it
runs:

- on Windows to `.\gradlew.bat`, elsewhere to `./gradlew`, keeping the arguments;
- the declared Java major is read from `build.gradle(.kts)`/`gradle.properties`;
- if the detected `java` is older, the check fails fast with a message naming both
  versions, instead of a Gradle exception 30 seconds in;
- otherwise it runs through the normal check rails: streamed output, the existing
  timeout (`CHECK_DEFAULT_TIMEOUT_SEC`, per-check `timeoutSec`, max
  `CHECK_MAX_TIMEOUT_SEC`) and cancellation untouched. The load-aware timeout work
  (#175) is not on this branch; when it lands, this code reuses its values rather than
  defining new ones.

## 15. Romanica reference profile

The owner's network as a worked example of everything above. **Privacy:** only the
public address `play.romanica.net` appears here - no raw IPs, Discord invite codes,
tokens or credentials. Commit counts, repo layouts, versions and market statistics from
the brief are **unverified** unless marked; they are not repeated as facts.

### 15.1 Repo stack (6 repos, Romanica-MC org)

CodeDen-side support is **generic builds per repo type** when the owner opens one of
these projects; this section is a profile, not new CodeDen code.

| Repo | What it is | Detection markers | CodeDen support |
|---|---|---|---|
| `RomanicaClient` | Fabric client mod (Gradle, JDK 25), gametests, `release.yml` tags → GitHub Releases → launcher bundle sync | `fabric.mod.json`, `gradle.properties` (`minecraft_version`, `loader_version`, `loom_version`), mixin configs | Generic Gradle build with the JDK gate + docs |
| `RomanicaLauncher` | Helios-based launcher (MIT verified), Electron/Tauri | `package.json` (`electron`, `@tauri-apps/api`), `electron-builder.yml` or `src-tauri/tauri.conf.json` | Generic Node build + docs checklist |
| `RomanicaPlugin` | Paper/Purpur plugin monorepo (parts 1-3) | `settings.gradle(.kts)` subprojects, `plugin.yml`/`paper-plugin.yml`, paperweight | Gradle rails, smoke check, everything in parts 1-3 |
| `romanica-backend` | Cloudflare Workers | `wrangler.jsonc`/`wrangler.json`/`wrangler.toml`, `package.json` with `wrangler` | Generic Node build; deploy is the user's (see the web toolchain session) |
| `romanica-frontend` | Workers frontend with custom domains | `wrangler.*` with `routes`/`custom_domain` | Generic build; pages documented below |
| `romanica-resourcepack` | Resource pack | `pack.mcmeta`, `assets/<namespace>/...` | Docs only |

#### RomanicaClient (Fabric mod)

- Markers verified against FabricMC's example mod: `fabric.mod.json` (`depends` on
  `minecraft`, `java`, `fabricloader`), and `gradle.properties` with
  `minecraft_version`, `loader_version`, `loom_version` (the current example targets
  Minecraft 26.4 and Java ≥ 25).
- Feature catalogue (modules, HUD elements, rendering hooks, keybinds) belongs in the
  mod's own docs as project-code patterns; CodeDen ships no mod code.
- **Azure sign-in** is a guidance pattern: Microsoft OAuth, tokens held in memory and the
  OS keychain, never logged. CodeDen handles no tokens.
- `imperiumclient:` **channel enforcement** is plugin messaging. Treat it as advisory
  only: a modified client can spoof a channel, so it is a compatibility/telemetry signal,
  never an anti-cheat.
- Release: `release.yml` on a tag → GitHub Releases → launcher bundle sync. Document the
  asset names and their sha256; the launcher verifies them.

#### RomanicaLauncher

- Helios Launcher (`dscalzi/HeliosLauncher`) is **MIT** and Electron + Node (verified).
- Detection: `package.json` dependencies `electron` / `@tauri-apps/api`, plus
  `electron-builder.yml` or `src-tauri/tauri.conf.json`.
- Full-flow test checklist: first run, sign-in (mocked), news feed, modpack download,
  launch, update, offline mode, uninstall. These are manual checklist rows, not
  CodeDen-run UI tests.

#### RomanicaPlugin

- The plugin monorepo of parts 1-3, built with the Gradle rails.
- **Per-backend APC is allocation-derived**: the brief's `ActiveProcessorCount=4` on a
  6-core host means that backend container was given 4 cores (the proxy/OS keep the
  rest). The full 6-core profile in §6 applies when a server owns all 6 cores; set APC
  to the container's share (see the note in §6). The total profile stands.
- Purpur/Paper config, plugin stack, prison systems, PayNow and tests: as above.

#### romanica-backend (Cloudflare Workers)

- Detection: a Wrangler config file (verified: `wrangler.json`, `wrangler.jsonc` and
  `wrangler.toml` are supported; `wrangler.jsonc` is recommended since Wrangler 3.91.0)
  and `package.json` depending on `wrangler`.
- Endpoint table (owner-supplied routes, shapes to confirm in code):

  | Endpoint | Method | Purpose |
  |---|---|---|
  | `/api/server/status` | GET | Server status for the site/launcher |
  | `/discord/interactions` | POST | Discord interactions endpoint |
  | `/discord/oauth/callback` | GET | Discord OAuth callback |
  | `/api/webhooks/paynow` | POST | PayNow webhook → delivery command |

- **PayNow webhook pattern**: verify the signature *before* parsing, reject stale
  timestamps, deduplicate by order id, answer 2xx quickly, then enqueue the delivery
  command and retry on failure. Secrets from `env` (`wrangler secret put`), never
  `vars` - Wrangler vars are plaintext in the config file.
- **Discord interactions**: verify the Ed25519 signature headers before acknowledging;
  answer the PING handshake. OAuth uses `state` (and PKCE if supported); the client
  secret stays in the Worker secret.
- `play.romanica.net` is the public game address; the frontend domain is separate.

#### romanica-frontend

- Workers with custom domains (verified pattern:
  `routes: [{ pattern: "example.org", custom_domain: true }]`).
- Pages table (placeholder - the real routes are unverified):
  `/`, `/store`, `/vote`, `/stats`, `/players`, `/legal`, `/discord`, `/status`.
- The frontend holds no secrets; it calls the backend.

#### romanica-resourcepack

- `pack_format` for 26.3 is **97.1** (verified; the brief's "97" is the major only).
  Since 1.21.9 Minecraft reads `min_format`/`max_format`, so write both.
- Lowercase namespaces/paths and atlas rules: see §9.

### 15.2 Game-design patterns

#### Cursus honorum (100 ranks, 10 prestige tiers, 8 eras)

```
rank n in 1..100:  cost(n) = round(a*n^2 + b*n + c)      // polynomial, a/b/c in config
prestige p in 1..10: resets rank to 1, grants multiplier 1 + 0.1*p
era e in 1..8:       a named band of ranks (boundaries in config, not a formula)
```

- Keep the formula in one `Progression` class with a config (`a`, `b`, `c`, rounding,
  caps); emit the 100 ranks as YAML with a generator script and assert monotonicity and
  no negative cost.
- Mine configs for the remaining mines: generate `MINE_A`...`MINE_Z` and prestige mines
  from a template (region, palette, reset seconds, rank gate).
- Sell-price curves: `price(item) = min(cap, base * (1 + growth)^tier)` emitted as YAML;
  assert that no item can be bought cheaper than it sells for (an arbitrage loop).

#### Legions

The Romanica name for the part-3 gangs (§4.12). Rename the domain (`Legion`, `legion_id`,
`legion_members`), keep `gangs` out of new code, and do it in one migration - a
half-rename is worse than either name.

#### Denarius economy

- Denarius is the main currency, implemented as the Vault `Economy` provider (§4.3), with
  the ledger as the source of truth.
- **Superseded by the owner's 2026-12-16 OP Prison decision:** the earlier "no rank for
  money - cosmetics and convenience only" policy is history. The operating rule now is
  **every purchasable item must also be earnable through gameplay, just slower**
  (§12.11), and the store is the revenue engine (§12.18). Kept here as history rather
  than deleted silently. Minecraft's commercial guidelines are the owner's to check -
  CodeDen gives no legal advice.

#### Era Aeternitatis (faction story)

- Branching chapters gated by rank: `Chapter { id, era, requiresRank, choices[] }` in
  YAML, persisted per player. Rewards are lore/cosmetic.
- Content is data, not Java: a story file per era, versioned with the plugin.

#### Feature rows (planned / verify)

The brief lists these as features; they may be partial. Each is marked
**planned/verify** until the owner's docs say otherwise - never as shipped.

| Feature | Status | Pattern note |
|---|---|---|
| Robots | planned/verify | idle helpers; bound offline accrual |
| Drones / auto-miners | planned/verify | idle production, cap and audit |
| Cursed enchants | planned/verify | strong effect with a drawback |
| Battle pass | planned/verify | season-bound, cosmetic/convenience rewards |
| Achievements | planned/verify | data-driven triggers |
| Collections | planned/verify | logbook of items mined |

### 15.3 Store catalog (Romanica)

**Superseded by the owner's 2026-12-16 OP Prison decision.** The earlier cosmetics-only
table is kept below as history; the current catalog is §12.18 (OP tiers), under the
operating rule in §12.11 (every purchasable item must also be earnable, just slower).

Historical (cosmetics-only) table:

| Product | Type | Placeholder | Notes |
|---|---|---|---|
| Cosmetic cloak | one-time | `$x.xx` | cosmetic only |
| Pet / particle trail | one-time | `$x.xx` | cosmetic only |
| Extra home slots | convenience | `$x.xx` | capped, no combat advantage |
| Cosmetic crate | one-time | `$x.xx` | cosmetic pool only |
| Season pass | seasonal | `$x.xx` | cosmetic/convenience track |
| Gift card | gift | `$x.xx` | redeemable |

### 15.4 Mineflayer Romanica tests (template rows)

| Test | Bot action | Pass condition |
|---|---|---|
| Core loop with pack load | accept the resource pack, spawn, mine, `/sell`, assert rank | pack applied, balance and rank correct |
| Legal | behavior points, record, arrest with a warden bot | record persists, sentence counts down |
| Legions | create, bank, leaderboard | bank and leaderboard update |
| Store GUI | open, click, verify | grant exactly once (test environment) |
| Seasons | `/season`, reset-vault preview | carry-over rules applied |

Plus the part-3 rows for anti-cheat false positives (a kick is FAIL) and performance
(15 bots on 6 cores, `/spark`, resource gates, max 3 retries).

### 15.5 Community and marketing

See §12. Romanica specifics: advertise `play.romanica.net` (never a raw IP), keep
Discord invite links out of the repository, and let the legal-system content angle (§12)
carry the brand.

## 16. Automation layer: MCP presets, wrappers and skills

The automation layer is a set of **external MCP servers the owner installs or writes**,
plus project skills. CodeDen's side is only its existing MCP configuration rails and its
checks loop: it bundles none of this code and hosts no credentials. Every wrapper below
runs in the owner's infrastructure.

### 16.1 Ashlar (live Paper MCP)

Verified from `CogFlux/ashlar` (README, checked 2026-12-17):

- **What it is**: a Paper plugin plus a Node MCP server. The plugin runs inside the
  existing Paper server (a panel-hosted one works) and talks to the MCP server over a
  WebSocket; the MCP server is a protocol adapter that can run over stdio or HTTP.
- **Compatibility (verified)**: Paper **26.2** tested (build 124), Paper **26.3** tested
  (build 5, alpha channel - the same jar, `api-version` stays 26.2), Paper 26.x expected.
  **Java 25 required.** Not supported: Minecraft 1.21.x and older, Folia, Bedrock.
  (So Ashlar is not a Folia option; keep that in mind for Romanica's Folia stack.)
- **The nine tools**: `mc_status`, `mc_players`, `mc_survey`, `mc_render`, `mc_build`,
  `mc_inspect`, `mc_snapshot`, `mc_restore`, `mc_command`.
- **Two install rows**:
  1. *External plugin*: the owner installs the Ashlar jar in the RomanicaPlugin server's
     `plugins/`, sets `server.token` (a long random value, never committed), a port, and
     optional `allowed-ips`, plus `mode: both | mcp | ingame | external`.
  2. *Node MCP server*: the owner runs it on their machine (`MC_PLUGIN_URL=ws://...`),
     as a local stdio server or over HTTP.
- **CodeDen side**: register the MCP server as a preset through the existing MCP
  configuration rails (the same local stdio Node server mechanics coordinated with the
  web toolchain session, 665c515e). Never bundle Ashlar code.
- **Use cases**: survey terrain, render images, build in bulk, inspect exact block data,
  snapshot/restore regions, run console commands, list entities/players and read server
  state.
- **Server-data-as-authority principle**: for block IDs, NBT and state on the current
  Minecraft version, ask the live server (`mc_inspect`, `mc_status`) instead of trusting
  a model's training data. The server is the authority; the model's memory is a hint.
- **Security**: the token authenticates; `allowed-ips` is optional (leave it empty behind
  a home connection). Never commit `plugins/Ashlar/config.yml`.

### 16.2 Pterodactyl MCP wrapper (template)

A Node MCP server the owner builds and runs in their own infrastructure (no CodeDen code
is bundled). Tools map to the verified Client API:

| MCP tool | Client API | Dry-run default |
|---|---|---|
| `server_power` | `POST /servers/{id}/power` (`start`/`stop`/`restart`/`kill`) | yes for `stop`/`kill` |
| `server_resources` | `GET /servers/{id}/resources` | read-only |
| `server_console` | `GET /servers/{id}/websocket` (**WebSocket**, not SSE) | read-only |
| `files_list` / `files_read` | `GET /files/list`, `GET /files/contents` | read-only |
| `files_write` | `POST /files/write?file=...` | yes |
| `files_delete` | `POST /files/delete` | yes |
| `backups_create` / `backups_list` | `GET/POST /backups` | no |
| `backups_restore` | `POST /backups/{id}/restore` | **yes, always confirm** |

Rules: the key (`ptlc_`) comes from env only; respect the **256 requests/minute** limit (verified; the brief's 240 was wrong) with caching and batching; a `dry_run` flag defaults to true for destructive tools; power/file-write/backup-restore execute only on an explicit go; take a backup before a deploy; run the deploy loop with **max 3 retries then a human alert**. CodeDen registers it as a preset and hosts no panel credentials.

### 16.3 PayNow MCP wrapper (template)

Tools per the verified Management API groups: products CRUD, coupons, orders,
subscriptions, gift cards, and a derived revenue summary (aggregate orders - there is no
single verified "revenue" endpoint). Exact paths are in PayNow's OpenAPI reference, not
here.

Same rules: `PAYNOW_API_KEY`/`PAYNOW_STORE_ID` from env only, `dry_run` by default, and
price/product changes are destructive actions that need explicit confirmation. The
store-GUI P0 verification flow (§12.10) is unchanged by this wrapper.

### 16.4 Mineflayer MCP/testbench row

The MineflayerTestbench HTTP wrapper (§11) exposes bot scripts as an API. Assertions are
fixed outcomes, not just "no crash": inventory contents, position within tolerance, chat
text received, balance/rank after an action. That extends the part 2/3 test matrix. Bots
run on the dev/CI machine only, never on the panel container.

### 16.5 Compile-and-fix loop

What CodeDen actually does (not a new feature): when a session is set to keep going until
checks pass, `.codeden/project.json` `checks` run after each agent turn
(`apps/server/src/services/sessions/checks-loop.ts`). A failing check's output is sent
back to the agent for another round, capped by `maxRounds` (default 3, configurable on the
session), with `maxConcurrentBuilds` limiting parallel builds. For Gradle, the wrapper
and JDK gate are in `apps/runner/src/workspace/gradle.ts` and `checks.ts`.

Gradle-specific guidance: read the **first** error from stderr, fix that, rebuild; don't
chase the last line of a stack trace. Cap the iterations (the `maxRounds` cap exists for
this reason) and surface the first error in your summary. A dependency-download failure is
not a code error: stop and report it instead of looping.

### 16.6 Skill files

How this codebase loads project skills (verified in
`apps/server/src/services/agent-config/catalog.ts`): **`<project>/.claude/skills`** for
Claude and **`<project>/.agents/skills`** for Codex; user skills live in the home
equivalents (`~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`). There is no
`.codeden/skills` directory. OpenCode also supports skills (its adapter reports
`skills: true`) and discovers them through its own server config - the exact project
path for OpenCode is **not verified here**.

Documented Romanica skill templates (each a `SKILL.md` with name/description and steps):

| Skill | What it covers |
|---|---|
| `plugin-dev` | Paper plugin conventions, module layout, commands, events |
| `mine-config` | mine YAML format, refill timers, generator usage |
| `enchant-dev` | enchant class pattern, level curves, EV math |
| `deploy` | backup → build → upload → start → verify → restore on failure |
| `test` | Mineflayer matrix, anti-cheat false positives, performance gates |
| `paynow` | product catalog, delivery commands, webhook flow |
| `marketing` | wiki SEO, content cadence, server lists |
| `season-reset` | archive → reset vault → carry-over → announce |
| `troubleshoot` | console errors, OOM, plugin conflicts |

Plan-before-code pipeline (the documented workflow): recon → plan → deps → implement →
test → review → docs → report.

### 16.7 Router pattern

Honestly: CodeDen's **PM/orchestrator is the router**. The PM session splits a task into
specialist sessions - this document's workstreams are the pattern - and each specialist
runs with its own tools and context.

Romanica roles mapped as session patterns (no new router code in this slice):

| Session role | Job | MCP tools |
|---|---|---|
| mine-config | generate and test mines |
| world-build | survey, build, render | Ashlar |
| QA | Mineflayer tests, anti-cheat false positives |
| deployer | Pterodactyl deploy loop | Pterodactyl wrapper |
| store | PayNow catalog, GUI verification | PayNow wrapper |
| content | wiki, quests, story |
| ops | backup, monitoring, season reset | Pterodactyl wrapper |

### 16.8 Safety invariants (every wrapper)

- **Backup before deploy**, verify after (Done/console, plugins list, TPS), **restore on
  failure**.
- **`dry_run` by default** for destructive tools: `server_power` stop/kill, file delete,
  backup restore, product price changes.
- **Rate-limit** with caching and batching (256/min for the panel).
- **State snapshot at session start** (plugins, TPS, revenue, members, commits) as recon,
  so a change can be compared with what it replaced.

## 17. Primary sources

- Paper docs: getting started (Java 25), project setup (Gradle/paper-api), userdev
  (paperweight), Aikar's flags, profiling (spark), Folia support, plugin.yml,
  server.properties, global configuration.
- Velocity docs: getting started (Java 25), player information forwarding (modern
  forwarding).
- Purpur: api.purpurmc.org (versions/builds), purpurmc.org docs (configuration).
- Plugin repositories: ViaVersion, ViaBackwards, Velocity, LuckPerms, Vault, WorldEdit,
  WorldGuard, GeyserMC.
- minecraft.wiki: Pack_format (resource and data tables).
- Pterodactyl: panel repository (`config/http.php`, `RouteServiceProvider`, `ApiKey`,
  `Task::POWER_ACTIONS`, websocket controller), Pterodactyl API docs (console details),
  panel requirements (MariaDB/MySQL only).
- Mineflayer: PrismarineJS/mineflayer `package.json`, README and `mineflayer/docs/api.md`;
  open PRs for 26.2-26.4; `se-fbk/MineflayerTestbench`.
- PayNow.gg: paynow.gg (pricing, payment methods) and docs.paynow.gg (commands and
  placeholders, game servers, test environment, Management API).
- Fabric: FabricMC/fabric-example-mod (`fabric.mod.json`, `gradle.properties`).
- Helios Launcher: dscalzi/HeliosLauncher (MIT, Electron + Node).
- Cloudflare: developers.cloudflare.com Wrangler configuration (JSON/JSONC/TOML support,
  custom domains).
- Ashlar: CogFlux/ashlar README (Paper plugin + Node MCP server, tools, compatibility).
- Oracle Java 25: the `java` man page (`ActiveProcessorCount`) and the G1 GC tuning
  guide (thread ergonomics, heap regions).

Re-check a number before pinning it: "latest" is a moving target, and this document is
dated on purpose.
