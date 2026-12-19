---
section: added
---

- **Web toolchain detection.** A project with a `package.json` now gets a web toolchain report at `GET /api/toolchain/web`: the detected framework (Next, Nuxt, SvelteKit, Astro, Angular, Remix, Qwik, Solid, Preact, Svelte, Vue or React), package manager, deploy markers, design-to-code MCP wiring (Figma), DTCG design tokens with Style Dictionary, the front-end library layers (animation, 3D, charts, forms, typography, icons, images, state, data), and a named state for each pipeline stage (dev, build, test, lint, typecheck, e2e, accessibility) with the command it would run. Probes read files only - no installs, builds or dev servers - and reports are cached per project folder until refreshed.
- **MCP presets.** The Add MCP server dialog offers presets for Figma (its hosted HTTP server) and shadcn (the `npx` stdio server), filling the same registration shape as any other server; the Figma preset writes no credentials, since sign-in stays in the MCP client.
