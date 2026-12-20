---
section: fixed
---

- **Piping a download into more interpreters now asks for approval.** `curl … | lua`, `curl … | Rscript -`, `curl … | bun run -`, `curl … | deno run -`, `curl … | ssh host` and `curl … | ssh host bash -s` are treated like `curl … | sh`, while a named program (`ssh host ls`, `bun run app.ts`, `lua script.lua`) still reads the download as data.
