# Web toolchain

How CodeDen works with a web/UI/UX project: the design-to-code rail, design tokens, the
framework and package manager it detects, the stages it reads from the project's own
scripts, the front-end library layers, the dev server, the Playwright and axe guards, the
deploy markers, and the MCP rail that registers the tools these stages use (the shadcn and
Figma MCP servers among them).

This document is the contract, like [the Minecraft one](minecraft-toolchain.md): it says
what CodeDen supports itself, what it only guides you through, what is planned, and what
it cannot do yet and why.

**Verified on 2026-12-18** against the sources named in each row. Anything that could not
be checked is marked **unverified** and is not presented as fact. Detection reads files
only: this slice installs and downloads nothing.

## The matrix

Status values:

- **supported** - CodeDen does it in this slice, or the repository already ships the code.
- **external** - the tool or service does it; CodeDen documents the workflow and gets out
  of the way. Not a CodeDen feature.
- **planned** - designed, not in this slice.
- **unavailable** - blocked; the blocker is named.

The design-to-code rows come first: that is where a web pipeline starts.

| # | Stage | Status | What CodeDen does / the blocker |
|---|---|---|---|
| 1 | Design→code: Figma MCP registration | **supported** | A Figma preset on the existing MCP rail (`{ "type": "http", "url": "https://mcp.figma.com/mcp" }`), plus detection of a Figma server in the project's `.mcp.json` (`configured`/`not-configured` with a named reason). |
| 2 | Design→code: Figma sign-in | **external** | The MCP client (Claude Code, Codex, ...) runs Figma's OAuth consent. CodeDen never handles Figma credentials, never automates the login and never scrapes Figma. |
| 3 | Design→code: Code Connect | **external** (Figma) + **supported** marker detection | Code Connect maps Figma components to your real components; detection reports `figma.config.json`. Requires a Professional+ plan and a Full or Dev seat (verified below). |
| 4 | Design→code: other tools (v0, Anima, Locofy, Builder.io Visual Copilot, Kombai, Figma Make) | **external** | Docs entries only: what each does, that they need their own account, and that CodeDen bundles none of their code and automates no account. |
| 5 | Design tokens: DTCG JSON | **supported** (detection) + **external** (authoring) | Detects DTCG token files (`$value`/`$type`) in bounded locations and reports them. The tokens are authored in your design tool. |
| 6 | Design tokens: Style Dictionary build | **external** | Detected from `style-dictionary` in `package.json`; the build is a project check or session command (`style-dictionary build`), never run by CodeDen on its own. |
| 7 | Design tokens: light/dark/brand modes | **external** | Modes are separate token sets per the spec's theming guidance; the doc shows a folder layout and how the build composes them. |
| 8 | Design tokens: cross-platform outputs (CSS variables, Tailwind theme, Swift, Kotlin, XML) | **external** | Style Dictionary transforms do it; the same token source feeds the iOS and Android toolchains (cross-referenced there). |
| 9 | Framework detection (Next, Nuxt, SvelteKit, Astro, Angular, Remix, Qwik, Solid, Preact, Svelte, Vue, React) | **supported** | Reads `package.json` dependencies and config files, meta-framework first, and reports the evidence (`package.json (next)`, `next.config.ts`). |
| 10 | Package manager (pnpm, npm, yarn, bun) | **supported** (existing) | Lockfile first, then `package.json#packageManager`; npm when a manifest exists and neither says otherwise. |
| 11 | Installing dependencies | **external** | `pnpm install`, `npm ci`, ... are yours. CodeDen never installs or downloads packages. |
| 12 | Dev server | **supported** (detection and config) | A `dev`/`start` script is `configured`; a framework command (`next dev`, `vite`) is `inferred`. `.codeden/project.json` `devServer` names command, port and cwd for app tests. |
| 13 | Build | **supported** (detection) | `build` script, else the framework's own build command. Running it is a check (external execution). |
| 14 | Unit tests | **supported** (detection) | `test` script, else a detected runner (vitest, jest, mocha, ava). |
| 15 | End-to-end tests | **supported** (detection) | `e2e`/`test:e2e` script, else Playwright, Cypress or WebdriverIO. Playwright is the documented primary. |
| 16 | Accessibility guards | **supported** (detection) | An axe package (playwright, cypress, jest, react or core) plus the stage that would run it. It names the capability; it does not prove a scan runs. |
| 17 | Lint | **supported** (detection) | `lint` script, else Biome or ESLint. |
| 18 | Typecheck | **supported** (detection) | `typecheck` script, else TypeScript plus `tsconfig.json` (`tsc --noEmit`). |
| 19 | Format | **external** | The project's formatter (Biome, Prettier, ...) is its own choice; no stage is detected for it. |
| 20 | Deploy/build targets | **supported** (detection) | Marker files name vercel, netlify, cloudflare, firebase or docker. Deploying is always user-run. |
| 21 | Recorded app tests (browser) | **supported** (existing) | `appTest` in `.codeden/project.json` is run by the app tester in the session browser, with steps, assertions and screenshots. |
| 22 | MCP preset rail | **supported** (existing + presets) | One registration shape for stdio, HTTP and SSE servers, written into the provider's own config with a diff preview, a backup and a connection test. Figma and shadcn presets fill it in. |
| 23 | shadcn MCP server | **external** tool, documented | `npx shadcn@latest mcp` registered through that rail. CodeDen bundles none of it and installs nothing. |
| 24 | Generic local-stdio Node MCP | **supported** shape, **external** tool | The same stdio shape with `command`, `args` and `env` (secrets in `env` only, never in `args`); `cwd` for Codex. The Romanica wrappers (Ashlar, Pterodactyl, PayNow, Mineflayer) are user-run Node servers registered this way, documented in `docs/minecraft-toolchain.md`. |
| 25 | Remote HTTP MCP | **supported** shape, external server | `{ "type": "http", "url": ..., "headers": ... }` is written natively for both providers. The server itself is hosted by someone else. |
| 26 | Starter checks from a detected project type | **supported** (existing) | A `web` project gets a starter `project.json` snippet (install, dev server, typecheck/test/build) from its own scripts and lockfile; it is a suggestion until you apply it. |
| 27 | Web toolchain settings surface | **planned** | The API reports per project (`GET /api/toolchain/web`); there is no settings section for it yet (the Minecraft one is the pattern). |
| 28 | Animation layer (Motion, GSAP, Lenis, WAAPI, Rive, Lottie) | **supported** (detection) + **external** | Detected from the manifest and listed with its evidence. Guidance prefers CSS/WAAPI first and honours `prefers-reduced-motion`. |
| 29 | 3D/WebGPU layer (Three.js `three/webgpu`, Babylon, PlayCanvas, TypeGPU) | **supported** (detection) + **external** | Detected from the manifest. Guidance keeps a WebGL2 fallback and tests both paths in Playwright. |
| 30 | Charts layer (Recharts, ECharts, D3, Visx, deck.gl) | **supported** (detection) + **external** | Detected from the manifest; the library is the project's choice. |
| 31 | Forms layer (React Hook Form, TanStack Form, Conform, Zod/Valibot, React 19 native) | **supported** (detection) + **external** | Detected from the manifest; guidance covers the native `useActionState` pattern too. |
| 32 | Typography layer (next/font, Fontsource, `font-display`) | **supported** (detection) + **external** | Fontsource packages are detected; `next/font` is documented for Next projects (it ships with Next, not as a package). |
| 33 | Icons layer (Lucide, Iconify) | **supported** (detection) + **external** | Detected from the manifest. |
| 34 | Images layer (AVIF, `<picture>`, lazy loading, Sharp, Next Image) | **supported** (detection) + **external** | `sharp` is detected; the markup guidance is documented. |
| 35 | State layer (TanStack Query, Zustand, Jotai, Redux) | **supported** (detection) + **external** | Detected from the manifest; the doc separates server state from client state. |
| 36 | API/data layer (tRPC, GraphQL, OpenAPI codegen, Prisma, Drizzle, Hono, Fastify) | **supported** (detection) + **external** | Detected from the manifest. |
| 37 | Live preview in the session browser | **supported** (existing) | The browser opens and drives the dev server an app test asks for; plain browsing starts nothing by itself. |
| 38 | Screenshot and visual tests | **external** | Playwright's `toHaveScreenshot` (this repo uses it with per-platform baselines); CodeDen only runs the configured check. |
| 39 | Bundle-size budgets | **external** | size-limit (as this repo uses) or the project's own budget tool; a check, not a CodeDen feature. |
| 40 | Web performance audits (Lighthouse, traces) | **external** | Done with the project's own tools or a configured MCP server (Chrome DevTools); CodeDen runs none of it by itself. |
| 41 | Installing browsers (`playwright install`) | **external** | Yours to run once; CodeDen never downloads a browser. |
| 42 | Component library and CSS (shadcn/ui, Tailwind) | **external** | The project's own dependencies; the shadcn MCP server helps an agent browse and add components, through the rail in §9. |
| 43 | Responsive/mobile, i18n, theming | **external** (project code) | Documented patterns for agents to scaffold in your project; CodeDen ships no design system. |
| 44 | Deploying | **external**, user-run | CodeDen documents targets and asks for approval if you tell it to run a deploy command. It never deploys on its own. |

## Verified versions (2026-12-18)

Checked against primary sources. "Latest" moves: re-check before copying into a build.

| Thing | Verified value | Source |
|---|---|---|
| Figma remote MCP endpoint | **`https://mcp.figma.com/mcp`**, HTTP transport | help.figma.com, "Get started with the Figma MCP server" (fetched 2026-12-18) |
| Figma MCP sign-in | The MCP client signs in to Figma on first connect and the user allows access; a `whoami` tool confirms the account | same source |
| Figma MCP plans | Starter, Professional, Education, Organization, Government, Enterprise | same source |
| Figma MCP rate limits | Per-plan, per-seat daily limits exist; the exact numbers are **unverified** here | same source points at "Access and rate limits" (not fetched) |
| Code Connect requirements | Professional, Organization, Government or Enterprise plan; Full or Dev seat; components connected with Code Connect | same source |
| DTCG spec | **2025.10** is the first stable version (announced 2025-10-28) | designtokens.org (fetched 2026-12-18), w3.org/community/design-tokens announcement |
| Style Dictionary | A DTCG-format participant; its own version and build docs are **unverified** here | designtokens.org adopter list |
| CodeDen web UI stack | React **19.3.1**, Vite **8.3.6**, TanStack Router 1.170.46, TanStack Query 5.107.1, Zod 4.6.7, Tailwind 4.3.5, jsdom 31.0.0, Recharts **3.8.0**, Three.js **0.187.0**, Lucide **1.70.0**, Fontsource Geist **5.3.0** | `apps/web/package.json` (this repository) |
| Test and browser tooling | Vitest **5.1.0**, Playwright **1.64.1**, `@axe-core/playwright` **4.14.1**, Biome **2.6.6**, TypeScript **7.0.2** | root and `apps/web` manifests (this repository) |
| shadcn CLI | **4.23.0** | `apps/web/package.json` (this repository) |
| shadcn MCP launch | `npx shadcn@latest mcp` (stdio); the docs configure it per client, and Codex needs the TOML added by hand | ui.shadcn.com/docs/mcp (fetched 2026-12-18) |
| shadcn remote HTTP endpoint | **unverified**: the MCP page documents the stdio server only, so no hosted URL is claimed here | ui.shadcn.com/docs/mcp (fetched 2026-12-18) |
| MCP registration shapes | stdio (`command`, `args`, `env`, `cwd`, `enabled`) and HTTP/SSE (`url`, `headers`, `bearerTokenEnvVar`, `enabled`) | `packages/contracts/src/agent-config.ts` (this repository) |
| Claude Code MCP files | user and local in `~/.claude.json`, project in `.mcp.json` | `docs/agent-config.md` (this repository) |
| Codex MCP file | `~/.codex/config.toml`, `[mcp_servers.<name>]` | `docs/agent-config.md` (this repository) |
| Framework and library package names | Only React, Vite, Playwright, `@axe-core/playwright`, shadcn, TanStack Query, Zod, Recharts, Three.js, Lucide and Fontsource are verified here (this repository). The rest are **unverified** in this session: they are the published package names, re-check on npmjs.com before relying on one | npm registry (not fetched here) |
| Node version this repo asks for | Node **24+** (`.nvmrc`), pnpm **10** | `AGENTS.md`, `.nvmrc` (this repository) |

## 1. Design-to-code (Figma MCP)

Figma's remote MCP server is a **hosted HTTP server** at `https://mcp.figma.com/mcp`; the
desktop app also has a local server, which this slice does not use.

- **Registration** is a preset on the existing MCP rail (§9):
  `{ "type": "http", "url": "https://mcp.figma.com/mcp" }`. Pick the provider, scope and
  name in the dialog as usual, choose the **figma** preset, review the diff and save. For
  Claude it lands in `~/.claude.json` or `.mcp.json`; for Codex in
  `~/.codex/config.toml`.
- **Sign-in** is the MCP client's: on first use it opens Figma's OAuth consent, and the
  user allows access. CodeDen never sees a Figma password, never opens a browser to log
  in for you and never scrapes Figma. Headers, if a token is needed, go through the
  existing header/secret fields (Claude expands `${VAR}` from the environment).
- **Detection** reads the project's `.mcp.json` only: a Figma server (by name, or by the
  `mcp.figma.com` host) is `configured`; otherwise `not-configured` with a named reason
  (`mcp-config-missing`, `mcp-config-invalid`, `figma-server-missing`,
  `figma-server-not-http`). User-scope servers in `~/.claude.json` are not probed - a
  documented limitation of this slice.
- **Code Connect**: `figma.config.json` in the project marks that mappings exist. Code
  Connect files (`*.figma.ts(x)`) map a Figma component to the project's real component,
  so generated code reuses your components instead of inventing new ones. The mapping is
  Figma's feature (Professional+ plan, Full/Dev seat); CodeDen detects and documents it.
- **Frame→code workflow**: copy the frame's link in Figma, ask the agent to read the frame
  through the Figma MCP server, then to implement it with the project's own components
  (Code Connect gives the exact names), its tokens (§2) and its library layers (§3).

Other design-to-code tools - **v0, Anima, Locofy, Builder.io Visual Copilot, Kombai,
Figma Make** - are external services with their own accounts and pricing. CodeDen
documents what they do and ships none of their code; it never creates an account or
automates a login for them. Their exact capabilities are **unverified** here (not
fetched from primary sources in this session).

## 2. Design tokens (DTCG)

The [Design Tokens Community Group](https://www.designtokens.org/) published the first
stable version of the format, **2025.10**, on 2025-10-28. It is the interchange format
this toolchain uses:

```json
{
  "color": {
    "brand": { "$type": "color", "$value": "#123456" }
  }
}
```

A token has `$value` (and usually `$type`); groups can carry `$type` for their children.

- **Detection** reads bounded locations (`tokens/`, `design-tokens/`, `src/tokens/`,
  `src/styles/tokens/`, `styles/tokens/`, plus `tokens.json` and `design-tokens.json` at
  the root), one level deep, at most 10 JSON files per folder and 512 KB per file, and
  reports `none`, `authored` (DTCG files found) or `build` (also `style-dictionary` in
  `package.json`).
- **Modes**: keep one file per mode (`light.json`, `dark.json`, `brand-a.json`) and let
  the build compose them. The spec's theming guidance covers resolving modes; the exact
  mechanism is **unverified** here beyond the format itself.
- **Build**: with Style Dictionary installed, run `style-dictionary build` as a project
  check or a session command. A typical config turns tokens into CSS variables, a
  Tailwind theme, Swift, Kotlin and XML. CodeDen never runs the build on its own, and
  never installs Style Dictionary.
- **Cross-platform**: the same token source feeds the iOS and Android toolchains. This
  document is the web one; the iOS and Android matrices carry the matching note.

## 3. Library layers

Detected from the manifest only, never bundled and never added to CodeDen's own
dependencies. Each finding is one entry with its category and the `package.json` evidence.

| Layer | Packages detected | Guidance |
|---|---|---|
| Animation | `motion`, `framer-motion`, `gsap`, `lenis`, `rive`, `@rive-app/react-canvas`, `lottie-react`, `lottie-web`, `@lottiefiles/dotlottie-react` | CSS/WAAPI first for simple motion; always honour `prefers-reduced-motion`; canvas animations (Rive, Lottie) cost bundle size - lazy-load them. |
| 3D/WebGPU | `three`, `babylonjs`, `@babylonjs/core`, `playcanvas`, `typegpu` | `three/webgpu` when WebGPU is available, a WebGL2 renderer as fallback; test both paths in Playwright (a headless browser may expose only one). |
| Charts | `recharts`, `echarts`, `d3`, `@visx/shape`, `@deck.gl/core` | Recharts for React dashboards, ECharts for big datasets, D3/Visx for custom marks, deck.gl for maps; keep data transforms outside render. |
| Forms | `react-hook-form`, `zod`, `valibot`, `@tanstack/react-form`, `conform`, `@conform-to/react` | React Hook Form + Zod (or Valibot) for complex forms; TanStack Form for framework-agnostic state; Conform for progressive enhancement; React 19 native `useActionState` + server actions for simple ones. |
| Typography | `@fontsource*` (prefix) | `next/font` in Next projects (self-hosted, no layout shift); Fontsource elsewhere; `font-display: swap`; subset. |
| Icons | `lucide-react`, `@iconify/react`, `react-icons` | Import icons individually; an icon set is a bundle-size decision. |
| Images | `sharp`, `next-image-export-optimizer` | AVIF first with `<picture>` and WebP/JPEG fallbacks, `loading="lazy"` and dimensions on every image; Sharp for build-time conversion; `next/image` in Next projects. |
| State | `@tanstack/react-query`, `zustand`, `jotai`, `redux`, `@reduxjs/toolkit` | Server state in TanStack Query; small client state in Zustand/Jotai or React's own `useState`/`useReducer`; Redux is kept for legacy stores, not new ones. |
| API/data | `@trpc/server`, `@trpc/client`, `graphql`, `@graphql-codegen/cli`, `openapi-typescript`, `prisma`, `@prisma/client`, `drizzle-orm`, `hono`, `fastify` | tRPC when both ends are TypeScript; GraphQL with codegen; OpenAPI types generated from the spec; Prisma/Drizzle for the database; Hono/Fastify as the HTTP server. |

Detection is a suggestion with evidence, like every other probe: a package can be
installed and unused, and a missing one can be replaced by a few lines of platform code.

## 4. Named states

Counts in this slice: 12 framework families plus `none`, 7 stages, 3 stage states,
3 overall states, 9 reason codes, 5 deploy targets, 9 library categories, 3 design-token
states and 2 design-to-code states.

Detection answers with names, never a bare boolean. The overall verdict is one of:

- **`ready`** - a `package.json`, a way to run the app (dev or build) and a test stage.
- **`partial`** - a `package.json`, but one of those is missing.
- **`unavailable`** - no `package.json` (or an unreadable one), or not one stage is named.

Each of the seven stages is one of:

- **`configured`** - the project names it in a `package.json` script.
- **`inferred`** - no script, but the framework or a detected tool provides the command.
- **`missing`** - nothing names it.

The design probes have their own states: design-to-code is `configured` or
`not-configured` (with a reason), design tokens are `none`, `authored` or `build`.

Every verdict carries `reasons[]` with a stable code and a human detail, so the UI never
has to guess: `project-dir-missing`, `package-json-missing`, `package-json-invalid`,
`framework-not-detected`, `dev-server-missing`, `build-missing`, `test-missing`,
`e2e-runner-missing`, `accessibility-guard-missing`.

`GET /api/toolchain/web?projectId=&refresh=1` returns one report per project (or the one
asked for). Probes read files only and reports are cached per project folder until
refreshed, exactly like the Minecraft report.

## 5. Framework signals

Detection reads `dependencies`, `devDependencies` and `peerDependencies`, then optional
config files, in this priority order: Next, Nuxt, SvelteKit, Astro, Angular, Remix, Qwik,
Solid, Preact, Svelte, Vue, React, then `none`. Frameworks nest - a Next.js app also
depends on React, a SvelteKit app on Svelte - so the first match is the outermost one.

| Family | Dependency | Config file read too |
|---|---|---|
| Next | `next` | `next.config.ts`, `.mjs`, `.js` |
| Nuxt | `nuxt` | `nuxt.config.ts`, `.js` |
| SvelteKit | `@sveltejs/kit` | `svelte.config.js`, `.ts` |
| Astro | `astro` | `astro.config.mjs`, `.ts`, `.js` |
| Angular | `@angular/core` | `angular.json` |
| Remix | `@remix-run/react` | `remix.config.js` |
| Qwik | `@builder.io/qwik` | `qwik.config.ts` |
| Solid | `solid-js` | - |
| Preact | `preact` | - |
| Svelte | `svelte` | `svelte.config.js` |
| Vue | `vue` | - |
| React | `react` | - |

`none` means the folder has a manifest but no known framework: a plain Vite site, or a
Node script that is not a web app at all. Detection is a suggestion, never a lock.

## 6. Package managers

`detectPackageManager` is the existing server helper; this slice reuses it:

1. a lockfile, in this order: `pnpm-lock.yaml` (pnpm), `bun.lock`/`bun.lockb` (bun),
   `yarn.lock` (yarn), `package-lock.json` (npm);
2. else `package.json#packageManager` (`pnpm@10`, `yarn@4`, ...);
3. else npm when a manifest exists, null when it does not.

Stage commands use the project's own manager:

| Manager | Script | Installed tool |
|---|---|---|
| pnpm | `pnpm run <name>` | `pnpm exec <tool>` |
| npm | `npm run <name>` | `npx <tool>` |
| yarn | `yarn run <name>` | `yarn <tool>` |
| bun | `bun run <name>` | `bunx <tool>` |

## 7. Stages

Seven stages: dev, build, test, lint, typecheck, e2e, accessibility.

- **dev** - `dev`, else `start`; inferred from `next dev`, `nuxt dev`, `vite` (SvelteKit,
  Qwik, Solid, Preact, Svelte, Vue, React when `vite` is installed), `astro dev`,
  `ng serve` (with `@angular/cli`), `remix vite:dev` (with `@remix-run/dev`),
  `react-scripts start` or `vue-cli-service serve`.
- **build** - `build`; inferred from the same frameworks' build commands.
- **test** - `test`; inferred from a runner dependency: vitest, jest, mocha, ava.
- **lint** - `lint`; inferred from Biome or ESLint.
- **typecheck** - `typecheck`; inferred from TypeScript plus `tsconfig.json`.
- **e2e** - `e2e`, else `test:e2e`; inferred from Playwright, Cypress or WebdriverIO.
- **accessibility** - an axe package found; `configured` when e2e or test is present
  (it runs inside that stage, and the command shown is that stage's), `inferred` when
  only the dependency is there.

A script always wins over an inference. An inferred command is run through the package
manager's exec form, so it uses the copy the project installed, not a global one.

## 8. Playwright and axe guards

Playwright is the documented end-to-end runner, and axe-core the accessibility guard.
This repository is the worked example:

- `apps/web/playwright.config.ts` runs `e2e/` against a real server and runner with the
  Fake provider, one worker, 60 s test timeout, traces on failure and per-platform
  screenshot baselines that CI never updates.
- `apps/web/e2e/support/a11y.ts` scans WCAG A/AA with `@axe-core/playwright` and fails
  only on serious or critical violations; moderate findings are printed.

Detection reports that the guard exists (the axe package) and which stage would run it.
It cannot know that a spec actually calls the scan - that is the test's job.

## 9. The MCP preset rail

There is one registration shape for every MCP server, and a "preset" is just values
filled into it - there is no separate preset schema. This is deliberate: the same shape
registers the Figma server, the shadcn server, a browser server, a local Node server you
wrote, and a remote HTTP server, for every workstream.

Coverage is three filled forms of that one shape: **remote HTTP** (Figma), **npx stdio**
(shadcn, Claude in Chrome) and **local Node stdio** (`node` + `args` + `env`). Secrets go
in `env` (stdio) or headers / the bearer-token variable (HTTP), never in command
arguments.

The presets today (`MCP_PRESETS` in `apps/web/src/components/agents/mcp-presets.ts`) are
**Figma**, **shadcn** and **Claude in Chrome**; the Add MCP server dialog shows them as
buttons that fill the form.

### The shape

From `packages/contracts/src/agent-config.ts`:

```ts
// stdio (npx, or a local Node server: command, args, env)
{ type: "stdio", command: "npx", args: ["shadcn@latest", "mcp"], env: {}, cwd: "..." }
// remote
{ type: "http" | "sse", url: "https://...", headers: {}, bearerTokenEnvVar: "..." }
```

`enabled` (Codex only) switches a server off without deleting it. Unknown native fields
are kept in `extra` and written back untouched.

### Where it lands

| Provider | Scope | File | Native form |
|---|---|---|---|
| Claude | user, local | `~/.claude.json` | `mcpServers` JSON |
| Claude | project | `.mcp.json` | `mcpServers` JSON |
| Codex | user | `~/.codex/config.toml` | `[mcp_servers.<name>]` TOML |

Every save shows a diff first, keeps a backup in `~/.codeden/backups/agent-config/`,
writes atomically and refuses to overwrite a file that changed on disk.

### Figma, remote HTTP

The preset is the verified hosted endpoint:

```json
{ "mcpServers": { "figma": { "type": "http", "url": "https://mcp.figma.com/mcp" } } }
```

Codex writes it as a URL server:

```toml
[mcp_servers.figma]
url = "https://mcp.figma.com/mcp"
```

Sign-in is the client's: it opens Figma's consent page and stores the token itself.
CodeDen writes no Figma token and automates no login. When CodeDen owns the lifecycle of
a server it injects, the runner starts it lazily on the first tool call and stops it
after five idle minutes (#92); servers a provider runs itself, like this one through
Claude Code or Codex, are started by that provider.

### shadcn, stdio

Claude (`.mcp.json`), from ui.shadcn.com/docs/mcp:

```json
{ "mcpServers": { "shadcn": { "type": "stdio", "command": "npx", "args": ["shadcn@latest", "mcp"] } } }
```

Codex (`~/.codex/config.toml`), same source:

```toml
[mcp_servers.shadcn]
command = "npx"
args = ["shadcn@latest", "mcp"]
```

The shadcn MCP page documents the stdio server only, so no hosted shadcn URL is claimed
here (**unverified**). A remote MCP server uses the same rail with the HTTP shape:

```json
{
  "mcpServers": {
    "remote": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${MCP_TOKEN}" }
    }
  }
}
```

Codex writes headers as a TOML table, or reads the bearer token from an environment
variable so the secret never sits in the file:

```toml
[mcp_servers.remote]
url = "https://example.com/mcp"
bearer_token_env_var = "MCP_TOKEN"

[mcp_servers.remote.http_headers]
X-Api-Key = "..."
```

SSE is Claude's shape (`"type": "sse"`); the Codex editor maps it to HTTP, because Codex
has no SSE transport in CodeDen's mapping.

### A local stdio Node server

The same shape as shadcn - any Node MCP server you wrote, started with `node`:

```json
{
  "mcpServers": {
    "mine": { "type": "stdio", "command": "node", "args": ["tools/mcp/server.mjs"], "env": { "TOKEN": "..." } }
  }
}
```

- **Secrets go in `env` only**, never in `command` or `args`: arguments show up in process
  listings and in the saved config file. Claude Code expands `${VAR}` in env values from
  your environment; Codex's stdio config takes the value as written (its
  `bearer_token_env_var` is for HTTP servers).
- `cwd` is written for Codex (its config has the field); CodeDen's Claude Code mapping has
  no `cwd` field, so it is not written there. `env` is written for both.
- No preset button prefills this form: the script path and environment are yours, and a
  preset with a made-up path would be worse than the empty form. The dialog's stdio
  fields are the mechanism.
- The **Romanica MCP wrappers** - Ashlar on a live Paper server, the Pterodactyl panel,
  the PayNow store, the Mineflayer testbench - are user-run Node servers registered this
  way. Their tools, credentials and workflows belong to
  [the Minecraft toolchain](minecraft-toolchain.md); this document owns only the
  registration mechanics.

### Testing and starting a server

**Test** (in the dialog, before saving) runs the MCP `initialize` handshake and
`tools/list` in the runner, next to your code, and shows the server's name and version,
its tools and how long it took. It gives up after 60 seconds, which leaves room for a
first `npx` fetch; CodeDen itself installs nothing. A successful test caches the tool
listing. Output through a CodeDen-managed server is capped (32,000 characters per text
block, 262,144 per result, with the full output kept as an artifact).

## 10. Dev server and app tests

`.codeden/project.json`'s `devServer` (`command`, optional `port`, optional `cwd`)
names how your app runs, and `appTest` holds a recorded browser test: ordered steps
(goto, click, fill), assertions (text, selector, status, console errors) and named
screenshots. The app tester starts or uses the dev server and runs the steps in the
session's browser, so a UI change can be proven without a person clicking it.

The browser is the same one the user watches. It opens a local dev server, reads the
page, acts on elements and takes screenshots - it never starts a server CodeDen was not
asked to start.

## 11. Build and deploy targets

Marker files, read only:

| Marker | Target |
|---|---|
| `vercel.json`, `.vercel/` | vercel |
| `netlify.toml` | netlify |
| `wrangler.jsonc`, `wrangler.json`, `wrangler.toml` | cloudflare |
| `firebase.json` | firebase |
| `Dockerfile`, `docker-compose.yml`, `compose.yml` | docker |

Deploying is always a user-run command. If you ask an agent to run one, the approval gate
asks you first; CodeDen never deploys on its own.

## 12. What CodeDen does not do

- It does not install packages, browsers or toolchains, and it downloads nothing.
- It does not sign in to Figma (or any design tool), store its tokens or scrape it.
- It does not put secrets in MCP command arguments: use `env` for stdio servers, headers
  or the bearer-token variable for HTTP ones.
- It does not run builds, token builds or dev servers on its own; a check or the app
  tester runs what you configured.
- It does not deploy.
- It does not prove an accessibility scan runs just because axe is installed.

## 13. Equivalence audit: what the fork already had

Before this slice, checked on the current fork main:

- **Already there:** project-type detection with a `web` type and a starter snippet
  (install, dev server, typecheck/test/build from the project's own scripts); package
  manager detection from lockfiles; `devServer` and `appTest` in `project.json`; the
  browser and app tester; the MCP editor with stdio, HTTP and SSE shapes for Claude and
  Codex, diff preview, backups and connection tests.
- **Missing, now added or documented:** framework-level detection (which framework,
  which runner), named per-stage states, design-to-code and design-token probes, the
  library layers, a web toolchain report and route, the Figma and shadcn MCP presets, this
  document, and the MCP preset rail's shapes written down for the shadcn, Figma and local
  Node servers.
- **Still missing (planned):** a settings surface for the web report (the Minecraft
  section is the pattern), and any UI for presets beyond the dialog buttons - user-scope
  MCP servers are not probed by design-to-code detection.
