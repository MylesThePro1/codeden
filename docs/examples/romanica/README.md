# Romanica examples

Copy-paste starting points for the Romanica repos, used by
[the Romanica dev kit](../../romanica-dev-kit.md). Every value that depends on a
repository (jar names, plugin name, npm scripts, ports) is a placeholder: check the
repository before committing.

```
RomanicaPlugin/project.json          Paper/Purpur plugin build + Minecraft smoke check
RomanicaClient/project.json          Fabric client mod build
RomanicaLauncher/project.json        Electron/Tauri launcher build and dev server
romanica-backend/project.json        Cloudflare Workers backend (Wrangler)
romanica-frontend/project.json       Cloudflare Workers frontend (Wrangler)
romanica-resourcepack/project.json   Resource-pack validator
romanica-resourcepack/validate_pack.py  Stdlib-only validator the check calls
mcp/                                 MCP presets: ashlar, pterodactyl, paynow, mineflayer-testbench
server/                              Exact JVM flag lines for a local Paper/Purpur backend and Velocity proxy
```

The `.codeden/project.json` files go in each repository's root as
`.codeden/project.json` (one file per repo, never the multi-repo folder). JSON has no
comments: where a value needs an explanation (the EULA acceptance, for example), it is in
the dev kit and in this folder's READMEs, not inline.
