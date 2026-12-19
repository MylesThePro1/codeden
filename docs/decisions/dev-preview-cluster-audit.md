# Dev-preview cluster audit

Source: the dev-preview cluster in `harperaa/codeharden` (MIT), read through its pull requests in
read-only mode. Nothing was posted there. This fork is MIT too (`LICENSE`); the code here was
written from the described behaviour, not copied.

The cluster is one feature grown over several pull requests: a project's dev server started in a
session's own worktree, a switch on every thread (off by default), settings for the command and
prepare command, a cross-project Dev Servers page, and a confirmation dialog that fits a short
window. A separate pair of pull requests adds a Prod preview: a second instance built from a
session's branch.

## Equivalence in this fork

| Cluster item | What upstream does | What this fork has today | Decision |
| --- | --- | --- | --- |
| Dev preview (#27) | Starts the project's dev server in a session's worktree on free ports; a strip shows state, link and log; PM thread previews the base branch. | No session-owned dev preview. The browser discovers listening dev servers (`apps/runner/src/ports.ts:85`, `apps/server/src/services/browser/browser-service.ts:187`) and opens one in a tab. An app test starts a dev server for its run and stops it afterwards (`apps/server/src/services/app-test/dev-server.ts:34`, `apps/server/src/services/app-test/app-test-service.ts:98`). The factory app preview runs the default branch in its own checkout, per project, and can be stopped (`apps/server/src/services/preview/preview.ts:30`, `apps/server/src/services/preview/preview.ts:221`). | Prerequisite, not in this slice. |
| Settings fill-in (#35, #37, #45) | Project Settings > Dev preview edits command, prepare command, port variables and link source (#35); the button follows the form state (#37); a CodeHarden checkout is prefilled (#45, identity-specific). | `.codeden/project.json`'s `devServer` is read by the app test, the factory preview and the docs (`packages/contracts/src/project-config.ts:229`, `packages/contracts/src/project-config.ts:255`) and `setup` by worktrees. A starter snippet can fill both for a new project from the New session view (`apps/server/src/services/projects/project-type.ts:126`, `apps/server/src/services/projects/project-type.ts:220`), but there is no editor for them afterwards. | Partly done. #45 is not applicable (upstream identity). This slice adds the editor for #35/#37: `apps/server/src/routes/projects.ts:91` and the Dev server section in Project Settings. |
| Switch on every thread (#49) | Every thread shows the switch; off until a person switches it on; the PM thread default is off; disabled with a reason where a preview can't run. | No switch and no preview to switch. | Not applicable until the prerequisite. Any switch must default off and be per thread. |
| Install again / prepare (#52) | A prepared record is not trusted once what the prepare made (`node_modules`) is gone; the prepare command is suggested from the lockfile; a `command not found` failure points at the settings. | The factory preview reinstalls when its dependency digest changes (`apps/server/src/services/preview/preview.ts:170`) and picks an install command when the project has no `setup` (`apps/server/src/services/preview/plan.ts:43`). The digest does not notice a deleted `node_modules`, and there is no session preview to hint at. The starter snippet suggests setup. | Partial. The reinstall check belongs to a follow-up that owns the preview's prepared record; this slice offers the prepare command in the settings editor. |
| Dev Servers page (#53) | Lists every project's and session's previews with owner, state, link, ports and uptime; stop on a row, selected or all; nothing can start one there. | No cross-project page. The browser's dev-server menu lists ports per session with no owner or state and no stop (`apps/web/src/components/workbench/browser/browser-toolbar.tsx:246`). The factory preview can be stopped per project (`apps/web/src/components/factory/app-preview.tsx:184`). | Needs the prerequisite: a list needs previews with owners. The page belongs beside the Control page (`apps/web/src/routes/control.tsx:15`) once they exist. |
| Short-window confirmation (#59, #60) | Caps the confirmation at the window height, scrolls its body, keeps the footer visible. | The shared dialog has no height cap or scroll (`apps/web/src/components/ui/dialog.tsx:41`); the Add project dialog caps itself (`apps/web/src/components/setup/add-project-dialog.tsx:152`) and has a short-window test (`apps/web/e2e/mobile-layout.spec.ts:324`). There is no dev-preview confirmation here to fit. | Follow the Add project pattern (`max-h-[calc(100dvh-2rem)]`, scrolling body, pinned footer) when the confirmation exists; do not change the shared dialog in this slice. |
| Prod preview (#92, #98) | Builds a session's branch into a second isolated instance, with its own home, ports, watchdog and background-work holds. | The factory app preview is the nearest thing: a separate checkout of the default branch, started per project and stopped on request. It never builds a session branch. | Not applicable for now. Upstream's version spans dozens of files of instance isolation; it is not a small slice. |

## Prerequisite design for a session dev preview

The smallest honest port of #27 and #49 in this fork:

1. Contracts for a preview's state (`idle`, `preparing`, `starting`, `running`, `stopped`,
   `failed`), its URL, log tail, ports and the actions (`start`, `stop`, `restart`), plus a
   per-session switch that defaults off. Round-trip tests.
2. A server service that owns at most one preview process per session, using the existing
   `PreviewProcess` (`apps/server/src/services/preview/process.ts`) and the app test's
   `DevServerLease` (`apps/server/src/services/app-test/dev-server.ts`), reading the session's
   frozen `devServer` (`Session.appTest`) and its workspace folder. Limits per project and in
   all, plus a port range.
3. Routes under `/api/sessions/:id/dev-preview` and a strip in the thread view with the switch,
   state, link and log. Off by default; only a person starts it. A session's stop stops its
   preview, and a server start sweeps leftovers.
4. Only after that: the prepare-record fix (#52), the Dev Servers page (#53) and the
   confirmation's short-window fit (#60).

## This slice

What this fork can honestly take from the cluster now:

- The audit above.
- Project Settings > Dev server (`apps/web/src/components/project/project-dev-server.tsx`):
  read and edit `.codeden/project.json`'s `devServer` and `setup` through
  `GET`/`PUT /api/projects/:id/dev-server`, with the detected dev command and prepare command
  offered. The save button is disabled until the form differs from what is stored (#37), the
  server keeps every other key, and it refuses a broken file or one changed since it was read.

It adds no preview UI: there is no switch, no page and no process to fake.
