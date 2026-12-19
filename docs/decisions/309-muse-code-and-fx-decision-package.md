# Decision package: Muse Code and fx provider integration (#309)

Status: **proposal for owner decision**. This document changes no code. It records what
Muse Code (Meta) and fx (Vercel Labs) are, which interfaces they actually expose, whether
they are present on this machine, and which CodeDen integration each piece of evidence
supports. Filed issue: <https://github.com/MylesThePro1/codeden/issues/309>.

Outcome so far: fx is integrated as an ACP provider (`changes/309-fx-provider.md`).
Muse Code is not integrated: its stable MSP adapter needs a machine with `muse` installed
to develop and verify against, and its ACP route is explicitly experimental.

## 1. Scope and rules

The question is how (and whether) to add `muse` and `fx` as providers. CodeDen's rule is
honest capabilities: the UI and orchestration read `ProviderCapabilities`, never a provider
id, and a provider only advertises what it has actually wired up. The integration rule for
this package is the same: **no fake interfaces** - nothing is registered or advertised
until it is backed by a documented interface and, where possible, verified against the
real binary.

Neither CLI is installed on this box (§4), so "verified" here means what the published
documentation and the existing ACP client's tests can prove, and nothing more.

## 2. Identification (primary sources)

| Product | What it is | Binary | Platforms | Sources |
|---|---|---|---|---|
| **Muse Code** (Meta) | Meta's terminal/CI coding agent, built for Muse Spark | `muse` | macOS, Linux, Windows | <https://dev.meta.ai/docs/muse-code>, <https://dev.meta.ai/products/muse-code> |
| **fx** (Vercel Labs) | Minimal open-source coding agent CLI in Zig, one native binary, embeddable | `fx` | macOS, Linux | <https://github.com/vercel-labs/fx>, <https://fx.sh/docs> |

## 3. Interfaces each product exposes (from its own docs)

### Muse Code

- **MSP (Muse Session Protocol)**, the stable path: `muse serve` runs "a stable, versioned
  session protocol"; `muse schema` prints the JSON schema; the TypeScript SDK is
  `@muse-code/sdk`, the Python one `muse-code-sdk`. The wire guide, generated method
  reference, schema bundle and a recorded transcript corpus are published at
  <https://meta-models.github.io/muse-code-sdk/1.5/>.
- **ACP v1**, experimental: `muse acp`. Meta's own words: "muse acp is experimental. It
  has no compatibility promise: its behavior can change, or the command can go away, in
  any release." Modes are Muse's four approval modes; read-only and plan modes are not
  supported yet. Auth is Muse login (device code) only.
- **Headless one-shot**: `muse exec "<prompt>"`.

### fx

- **ACP v1 server**, documented and stable enough to publish a method table:
  `fx acp` over stdio. Supported methods include `initialize`, `session/new`,
  `session/load`, `session/resume`, `session/list`, `session/close`, `session/prompt`,
  `session/cancel`, `session/set_config_option` and `session/set_mode`. It also documents
  steering (`_meta.fx.steer`), images and embedded resources, MCP servers over stdio and
  HTTP, modes `auto`/`ask`/`full-access`, model/effort/fast/ultrafast selectors, and
  `usage_update`. Source: <https://fx.sh/docs/using-fx/acp>.
- **One-shot**: `fx ask [--json]` (`final_output` in the JSON).
- **libfx** SDK (Node addon / WASM) for embedding.

## 4. Box presence (read-only check)

Checked on this Windows box without installing anything:

| Tool | On `PATH` | In `%USERPROFILE%\.local\bin` |
|---|---|---|
| `muse` | no | no |
| `fx` | no | no |

Neither can be started, so neither interface can be exercised against the real product
here. fx additionally ships installers for macOS and Linux only; it would run on Windows
only through something like WSL.

## 5. Fit with CodeDen's provider model

- CodeDen already has a generic ACP v1 client (`packages/providers/src/acp/`) and two
  vendor layers on it (Cursor `agent acp`, Antigravity `agy acp`). A vendor layer is an
  `AcpAgentSpec` (label, args, auth method, mode ids, extensions) plus detection, models
  and a probe.
- **fx fits the ACP preset directly**: `fx acp` is exactly the surface `AcpSession`
  drives, and fx documents its ACP behaviour (modes, config options, steering, images,
  MCP) rather than leaving the client to guess.
- **Muse Code fits in two very different sizes**:
  - an **ACP preset** (`muse acp`) is small - the same vendor-layer shape as Cursor - but
    rides an interface Meta explicitly refuses to keep compatible, with no read-only or
    plan mode, and no way to verify it here;
  - an **MSP adapter** (`muse serve`) targets the stable interface but is a new protocol
    client (framing, envelope ids, item-revision fold, approvals, resume, durability
    profiles, exit classification) with its own mapper to CodeDen's `AgentEvent`s. That is
    a project, not a slice, and it cannot be proven correct without a `muse` binary to
    replay the transcript corpus against.
- A **one-shot wrapper** (`muse exec`, `fx ask --json`) does not fit the provider model:
  no approvals, no steering, no interrupt, no session resume.

## 6. Options matrix

| # | Option | Evidence | Size | Verifiable here | Risk | Verdict |
|---|---|---|---|---|---|---|
| F1 | fx ACP preset (`fx acp`) | fx's documented ACP v1 server | one vendor layer + wiring | with the fake ACP agent | L: experimental-permission modes, no fx binary | **recommended** |
| F2 | fx one-shot (`fx ask --json`) | documented | small | partially | H: no approvals/steering/resume | not a provider |
| F3 | fx libfx embedding | documented SDK | large (native addon) | no | H | out of scope |
| M1 | Muse ACP preset (`muse acp`) | documented but experimental | one vendor layer + wiring | with the fake ACP agent only | M-H: Meta may change or remove it; no plan/read-only modes | stopgap at most |
| M2 | Muse MSP adapter (`muse serve`) | stable, versioned, full docs + corpus | large: new protocol client + mapper + tests | **no** without a `muse` binary | M: unverified against the real host | **correct long-term path**, needs a machine with `muse` |
| M3 | Muse one-shot (`muse exec`) | documented | small | partially | H: no approvals/steering/resume | not a provider |
| D0 | Decision package only (this document) | all of the above | docs | n/a | none | done now |

## 7. What an ACP preset touches

For either product, an ACP provider is not one file: it follows the Antigravity/Cursor
pattern across the workspace. The full surface, measured from `antigravity`'s usages:

- `packages/providers/src/<vendor>/` (adapter, detect, models, probe, maybe permissions,
  index) and `packages/providers/src/registry.ts`.
- Contracts enums and display strings (`packages/contracts/src/api.ts`,
  `updates.ts`, `project-config.ts`), with round-trip tests.
- Server: setup checks (`services/setup/check-*.ts`, `checks.ts`, `check-base.ts`,
  `setup-service.ts`, `tool-lookup.ts`), session provider order, usage report/alerts
  labels, sign-in reducer label, CLI update commands, factory availability/allow-lists.
- Web: provider logos, model-picker logic, setup checklist, usage palette/format, mock
  fixtures.
- Docs plus a `changes/` fragment.

That is roughly 30 files per provider. It is real work, but it is the established
pattern, and none of it needs the CLI installed to typecheck or to pass the fake-agent
tests.

## 8. Recommendation

1. **fx: do F1** - add fx as an ACP vendor layer on `fx acp`, with detection (binary
   `fx`, not installed on Windows), models from the ACP handshake, and the documented
   modes/steering/usage wired through the generic client. No fx-specific protocol code.
2. **Muse: do M1 only as an explicitly experimental stopgap, or wait for M2.** The stable
   interface is MSP; an ACP preset would be honest only if it is labelled experimental
   (Meta's own compatibility statement) and if its missing plan/read-only modes are
   reflected in capabilities. An MSP adapter should be built on a machine where `muse`
   is installed, against the published transcript corpus, before Muse is advertised as a
   supported provider.
3. **Do not wrap the one-shot commands as providers** (F2, M3).
4. **Record the box limitation in the issue**: neither product can be verified live here,
   so acceptance for either integration needs a run on a machine with the CLI installed.

## 9. Verification limits

- Neither `muse` nor `fx` is installed here; no claim in this package rests on running
  them.
- The ACP presets can be exercised only against a scripted ACP agent, which proves the
  CodeDen wiring, not the vendor's behaviour behind it.
- The MSP protocol documentation is versioned (1.5, schema fingerprint
  `sha256:0251a12c...`), so an adapter must pin the version it implements and check the
  fingerprint at `initialize`.

## 10. Owner decisions

1. **fx**: approve the ACP preset as a real provider (recommended), or keep it
   documentation-only?
2. **Muse**: build the experimental ACP stopgap now, or hold until an MSP adapter can be
   developed and verified on a machine with `muse` installed (recommended)?
3. **Priority**: is fx or Muse the more valuable integration to land first?

## 11. Sources

- Muse Code overview: <https://dev.meta.ai/docs/muse-code>
- Muse Code product/subscription page: <https://dev.meta.ai/products/muse-code>
- Muse Code developer docs (MSP, SDK, ACP): <https://meta-models.github.io/muse-code-sdk/1.5/>
- Muse editors over ACP: <https://meta-models.github.io/muse-code-sdk/1.5/guides/editors-acp/>
- fx repository and README: <https://github.com/vercel-labs/fx>
- fx ACP server: <https://fx.sh/docs/using-fx/acp>
- fx manual index: <https://fx.sh/llms.txt>
