# CodeDen for VS Code

The first IDE slice: a thin VS Code extension over CodeDen's local HTTP API. It does not
replace the CodeDen UI; it puts the session list and the things that wait on you where you
already work.

## What it does

- **CodeDen view** in the activity bar: projects, their sessions, and pending approvals.
- **Connect/status**: the status bar shows connected or the error; `CodeDen: Connect` checks
  `/api/health`.
- **Open in web UI**: a session opens at `/sessions/<id>` in the CodeDen web app.
- **Send message**: from a session's inline action or the command palette.
- **Approvals**: approve once or deny from the approval's inline action.

The token is stored in VS Code's SecretStorage, never in settings or on disk by the extension.
The server URL is `codeden.serverUrl` (default `http://127.0.0.1:4318`).

## Token

The extension needs a bearer token for the CodeDen server. The intended source is a scoped
token from #176 (remote agent API). That is not landed yet; until it is, a local user can paste
the install token for testing with `CodeDen: Set Token`. The extension never reads a token from
disk itself, and it does not invent a second token type.

## Development

```
pnpm --filter @codeden/vscode build      # tsc -> dist/ (CommonJS, what VS Code loads)
pnpm --filter @codeden/vscode typecheck  # tsc --noEmit
pnpm exec vitest run apps/vscode/test    # API client against a fake HTTP server
```

Open the folder in VS Code and press F5 (Run Extension) to try it. There is no headless VS
Code test in this slice: `@vscode/test-electron` downloads a VS Code build, and this change was
made on a machine where that download is not reliable. The API client - everything that can
break without the UI - is covered by the unit tests instead.
