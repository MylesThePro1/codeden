# This CodeDen fork

This repository is the `MylesThePro1/codeden` fork of CodeDen. It retains the upstream project’s MIT license, setup requirements and general usage. This page describes fork-specific provider additions and how to build this checkout.

## Added free-agent providers

These integrations use the services’ own applications, accounts, credentials and limits. A free model or free plan is not a guarantee of unlimited use. Check each service’s current terms and obtain any permission it requires before automating it; CodeDen cannot grant that permission or verify your plan’s eligibility.

| Provider | What you need | How work is sent |
|---|---|---|
| **freecode** | Install and sign in to the freecode desktop app (the current adapter detects its Windows and macOS installs). In **Settings → Free agents**, use **Copy prompt** and send it in a freecode chat with Full access. Keep the app and a listening chat available. | After that setup, CodeDen sends tasks to the listening chat automatically. freecode sessions can open pull requests: CodeDen pushes the session branch and uses the local `gh` sign-in to open the PR. GitHub CLI authentication and a writable Git remote are required. |
| **Freepi** | Install Pi and add your Freepi key to Pi. | Runs through Pi using a Freepi model available in Pi. CodeDen does not have a separate Freepi credential field. |
| **DeepAI Code** | Install the DeepAI Code desktop app (the current adapter detects Windows and macOS installs) and sign in there. | Uses the app’s own CLI and signed-in account. CodeDen offers the models reported by the app as using no daily credits. |
| **Freebuff** | Install Freebuff and sign in. | By default, CodeDen shows you the task to send in Freebuff’s app, then reads the resulting chat. **Send automatically** is off by default. Turning it on requires Freebuff’s permission and the Freebuff CLI installed and signed in (`npm install -g freebuff`, then run `freebuff` once). |
| **Capy** | Save a Capy API token in **Settings → Free agents**, then pair this computer by running `capy dock` and approving/naming it in Capy. | Particle-1 is the model CodeDen offers through Capy’s API. The ad-funded GLM-5.3-Flash and DeepSeek V4.1 Flash are presented as hand-sent choices: a person sends the task from Capy’s app, and CodeDen follows the answer. The Capy **Send automatically** setting is off by default. If enabled, CodeDen attempts API sending and falls back to hand-sending if Capy rejects the model. Capy’s free plan may not cover commercial work; check Capy’s terms and your plan before business use. |

**Automatic versus hand-sent work:** freecode sends automatically after you set up a listening chat; Freepi and DeepAI Code run when CodeDen starts a session with them. Freebuff and Capy’s **Send automatically** settings default to off. With Capy’s setting off, its free GLM and DeepSeek tasks can only be sent by a person from Capy’s app. If Capy automatic sending is enabled, current code attempts the API first and falls back to hand-sending when Capy rejects it. Freebuff requires permission before automatic sending. I could not verify Capy’s current account-specific policy, so keep those messages manual unless Capy has explicitly permitted automation for your account. Check each service’s terms and your account’s permissions before automating any service.

### Usage reporting

The **Usage** page records usage reported by CodeDen sessions. Freepi sessions run through Pi and appear under Freepi; Freebuff reports token usage when its chat provides it. Freecode reads its tokens from the app's own message store (read-only) and DeepAI Code reports the token total its CLI includes with the result. Capy and Freebuff turns whose provider reports no token usage get a tokenizer-style estimate from their transcript, marked "estimated" in the report; the same estimate covers past turns with no reported usage. CodeDen also reads freecode and DeepAI Code usage from their local app databases for chats it did not start, in read-only mode, and skips turns already in CodeDen’s ledger. Those local reads cover the activity available in those app databases; they are not provider billing statements. Estimated or API-equivalent prices shown for free models are estimates, not charges.

## Build and run this fork

Use a checkout of this repository, not an npm package or installer from another repository. Requirements are Node.js 24.5.0 or newer, Git and pnpm 10.

```sh
git clone https://github.com/MylesThePro1/codeden.git
cd codeden
pnpm install
pnpm build
node apps/cli/dist/cli.js
```

This builds the web app and bundled CLI, then runs that CLI from the checkout. To build a desktop app for the current operating system, run:

```sh
pnpm desktop:dist
```

The desktop installer output is under `apps/desktop/release/`; install the generated installer using your operating system’s normal installation flow. `pnpm desktop:build` builds an unpacked desktop app instead.

GitHub Actions are disabled for this fork, so its workflow checks do not run on GitHub. Run the core checks locally before sharing changes:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

The workflow files remain in the repository, but the fork’s current Actions setting prevents them from running. The fork’s Releases page may be used to check whether a release has been published; it listed no releases when this guide was prepared.
