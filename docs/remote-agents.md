# Remote agents: scoped tokens

CodeDen can give an external agent its own **scoped token**, so an agent acting for you (Claude Code, Codex, a ChatGPT-style MCP client) can see what CodeDen is doing and act on your inbox while you're away from the computer. CodeDen ships the endpoint, the tokens and this document: **no relay, no cloud service, no mobile app**.

**The main case is an agent on your own computer** (Claude Code with its remote-control feature, Codex desktop, or any local agent you drive from your phone through its vendor's own remote session): it reaches CodeDen on `127.0.0.1`, so no tunnel or VPN is involved at all. The token is still scoped and audited there, because several agent processes and contexts share one PC. A network path you already control (LAN, Tailscale/VPN, or your own HTTPS tunnel) only matters for the secondary case, an agent running on another machine.

The endpoint is an MCP server (Streamable HTTP) at `/remote/mcp`, separate from CodeDen's internal `/mcp` (which stays loopback-only and takes session tokens).

## What a token can and cannot do

| Scope | Tools |
|---|---|
| `read` | `list_projects`, `get_project_status`, `list_sessions`, `get_session`, `get_pr_status`, `list_inbox` |
| `control` | everything `read` allows, plus `resolve_approval`, `answer_question`, `send_session_message` |

A `control` token can approve or reject a pending approval, answer a pending question and send a message to a session. It goes through the same inbox rail as your own clicks: the session gets the decision, the inbox item records `decidedBy: "remote"` and the token's label, and the event log gets a `remote_agent.action` audit row naming the token.

What no token can do, whatever its scope:

- **Manage tokens.** Minting, listing and revoking need the local install token or local UI cookie. A token can never create another token, list them or revoke them.
- **Read secrets, files or CodeDen's own data.** There is no tool for them on this surface.
- **Approve access to secrets.** An approval asking for secret access is refused to remote tokens and stays with you at the computer.
- **Change settings, network access, projects or sessions' configuration.** There is no tool for them.

The scope narrows your own authority; it never widens it.

## Turning it on (on the computer)

Remote agent access is off by default. It is stored in `<home>/remote-agents.json` (owner-only), next to the token hashes, outside `settings.json`.

The easiest way to manage access is **Settings → Connections → Remote agents** on the computer running CodeDen. Turn on remote-agent access to enable the endpoint, and create a token with the smallest scope that works for your client. The token appears once after creation: copy and save it before leaving the page. The token list shows labels, scopes, creation and last-use times, and revoked status, but never shows token secrets. Revoke a token there when you no longer need it. If a client runs on another device, also allow other devices to use tokens; this setting requires a network path, such as Network access or a VPN/proxy you control.

The API examples below remain available for scripted setups. With CodeDen running on `http://127.0.0.1:4317`:

```sh
# The install token is in ~/.codeden/install-token (%USERPROFILE%\.codeden\install-token on Windows).
TOKEN=$(cat ~/.codeden/install-token)

# 1. Turn remote agent access on (loopback clients only until step 2).
#    The same switches are in Settings → Connections → Remote agents.
curl -s -X PUT http://127.0.0.1:4317/api/remote-agents \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"enabled":true}'

# 2. Only if the agent is on another device: allow tokens over the network.
#    This is the explicit "I understand" - read "Reaching your computer" first.
curl -s -X PUT http://127.0.0.1:4317/api/remote-agents \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"enabled":true,"allowRemote":true}'
```

Without `allowRemote`, a request from another device is refused even with a valid token. Within the same computer, `enabled` is enough.

For another device to reach CodeDen at all, **network access** must be on too (Settings › Network access, or `codeden network on`); see [remote-access.md](remote-access.md). Its password protects the browser UI; the agent endpoint uses the bearer token instead.

## Creating a token

```sh
curl -s -X POST http://127.0.0.1:4317/api/remote-agents/tokens \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"label":"phone-claude","scopes":["read","control"]}'
```

The answer has the token once:

```json
{
  "token": "cda_…",
  "record": {
    "id": "…", "label": "phone-claude", "scopes": ["read", "control"],
    "createdAt": "…", "lastUsedAt": null, "revokedAt": null
  }
}
```

- **Save the token now**, in the client's config or a password manager. CodeDen keeps only its SHA-256 hash and can't show it again.
- **Label** it for the client or place it lives in (`phone-claude`, `desk-codex`): the label is the actor in the audit trail.
- **Pick the smallest scope** that works: `read` for "what is happening", `control` only when the agent should act.
- `GET /api/remote-agents` lists every token with its scopes, `lastUsedAt` and `revokedAt` (never the token or hash).

## Pointing the agent at CodeDen

The URL is `http://127.0.0.1:4317/remote/mcp` (adjust the port) on the computer itself, or `http://<lan-or-tailscale-address>:4317/remote/mcp` from another device - or your `https://` proxy address.

**Claude Code** (on the same computer):

```sh
claude mcp add --transport http codeden http://127.0.0.1:4317/remote/mcp \
  --header "Authorization: Bearer cda_…"
```

or in `.mcp.json`:

```json
{
  "mcpServers": {
    "codeden": {
      "type": "http",
      "url": "http://127.0.0.1:4317/remote/mcp",
      "headers": { "Authorization": "Bearer cda_…" }
    }
  }
}
```

**Codex** (`~/.codex/config.toml`; check `codex mcp --help` for your version's exact keys):

```toml
[mcp_servers.codeden]
url = "http://127.0.0.1:4317/remote/mcp"
http_headers = { Authorization = "Bearer cda_…" }
```

**ChatGPT desktop and other MCP clients**: add a remote MCP server/connector with `http://127.0.0.1:4317/remote/mcp` (or your HTTPS tunnel URL when the client runs elsewhere) and the bearer header, where the client lets you set headers. Many hosted clients require OAuth instead, which CodeDen does not implement in this version: if the app can't send an `Authorization` header, run a small local MCP bridge on the computer that adds it. A cloud-only chat with no runtime on your PC is out of scope (see "Reaching your computer"). CodeDen makes no assumptions about a specific client's UI; the transport is standard Streamable HTTP.

Start with a read-only request (`list_projects` or `list_inbox`) to check the connection before giving the agent `control`.

## Reaching your computer

CodeDen binds `127.0.0.1` by default. This feature adds no listener: an agent on the same computer needs nothing else, and one on another device rides the existing opt-in network listener (network access).

- **Same computer (the main case)**: the agent runs on the PC (Claude Code's remote control, Codex desktop, a local bridge) and uses `http://127.0.0.1:4317/remote/mcp`. No tunnel, VPN or network access setting is needed. Several agent processes share the PC, which is why the token is still scoped, labelled and audited.
- **Agent on another device**: turn network access on (Settings › Network access) and allow remote tokens, then use an address that device can reach. Over your own VPN, Tailscale is the easiest: install it on both devices, sign into the same tailnet, and use the computer's `100.x.y.z` address shown in Settings › Network access. Keep **Funnel off**: CodeDen is for your devices, not the public internet. WireGuard, your router's VPN or the LAN work the same way; guest networks often isolate devices.
- **HTTPS through a tunnel or reverse proxy**: CodeDen does not terminate TLS. Put Tailscale Serve, Cloudflare Tunnel or your own proxy in front of `127.0.0.1:4317`; the proxy owns the certificate. For a proxy on this computer, add its address once with `codeden network origin add https://<host>[:port]` and consider `codeden network on --loopback-only` (see [remote-access.md](remote-access.md)).

**Out of scope: cloud-only chat.** A ChatGPT or Claude web app with no runtime on your PC cannot reach a home computer without a public relay, and CodeDen ships none. Use an agent that runs on your machine (or your own tunnel and a client that can send an `Authorization` header).

> **Plain http is not private.** Over LAN or a plain tunnel, anything on the path can read the bearer token and the answers. Use a VPN, or HTTPS through a proxy you control. Never forward CodeDen's port on your router to the internet.
>
> Windows may ask about the firewall the first time; allow private networks only.

## Revoking and rotating

```sh
# Revoke one token (the label and history stay listed)
curl -s -X DELETE http://127.0.0.1:4317/api/remote-agents/tokens/<id> \
  -H "Authorization: Bearer $TOKEN"

# Stop every token at once
curl -s -X PUT http://127.0.0.1:4317/api/remote-agents \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"enabled":false}'
```

Revocation takes effect on the token's next request. To rotate: create a new token, update the client, revoke the old one. Revoke a token when its client is retired, its config may have leaked, or you don't recognise its last use.

## Threat model, briefly

- **The token is a password** for your CodeDen status and inbox within its scope. Anyone who has it and can reach the endpoint can use it. 256-bit random tokens can't be guessed; leaking one is the real risk. Keep it in the client's config, not in chat logs or shell history (`--header` shows in process lists; prefer the client's config file).
- **At rest** CodeDen keeps only the SHA-256 hash, never the plaintext, and never logs it.
- **Least privilege**: a `read` token can't approve anything, even if the client asks. A `control` token still can't reach secrets, token management, settings or CodeDen's files.
- **Audit**: control actions are attributed to the token's label in the event log and on the inbox item; reads update the token's last-used time.
- **Transport**: encrypt the path (VPN or HTTPS proxy). CodeDen trusts only a proxy on this computer that you named, never forwarding headers or Tailscale identity headers by themselves.
- **The install token is never accepted** on the remote agent endpoint, and remote agent tokens are never accepted by the HTTP API.

## A note on quotas

Call CodeDen when you need something, not in a loop. CodeDen's own GitHub sync is paced (#169/#173) and your model provider's quota is yours: an agent that polls continuously burns it. One `get_project_status` or `list_inbox` on demand is the intended pattern.
