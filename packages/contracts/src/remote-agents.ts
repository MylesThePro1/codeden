import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * Remote agent access (#176): scoped tokens so an agent running for the owner
 * (Claude Code, Codex, a ChatGPT-style client) can see CodeDen's status and act on
 * its inbox through a transport the owner already controls (LAN, Tailscale, their
 * own tunnel). CodeDen ships no relay and no app of its own.
 *
 * The tokens are CodeDen's own, never the install token or a session's MCP token.
 * Only their SHA-256 hash is stored, they are shown once, and they carry at most
 * `read` and `control`. Managing them needs the local install token or the local
 * UI cookie: a remote token can never mint, list or revoke tokens.
 */

/** What a remote agent token may do. `control` also reads what it acts on. */
export const RemoteAgentScope = z.enum(["read", "control"]);
export type RemoteAgentScope = z.infer<typeof RemoteAgentScope>;

/** Longest token label (shown as the actor in the audit trail). */
export const REMOTE_AGENT_LABEL_MAX = 100;
/** Prefix of remote agent tokens, so they are recognisable (and never confused with others). */
export const REMOTE_AGENT_TOKEN_PREFIX = "cda_";

/** Whether `scopes` allow `scope` (a `control` token may also read). */
export function remoteAgentAllows(
  scopes: readonly RemoteAgentScope[],
  scope: RemoteAgentScope,
): boolean {
  if (scope === "read") return scopes.includes("read") || scopes.includes("control");
  return scopes.includes("control");
}

/** A token as listed: its label, scopes and lifecycle, never its secret or hash. */
export const RemoteAgentToken = z.object({
  id: Id,
  label: z.string().min(1).max(REMOTE_AGENT_LABEL_MAX),
  scopes: z.array(RemoteAgentScope).min(1),
  createdAt: Timestamp,
  lastUsedAt: Timestamp.nullable(),
  revokedAt: Timestamp.nullable(),
});
export type RemoteAgentToken = z.infer<typeof RemoteAgentToken>;

/** A stored token: the public fields plus the SHA-256 hash of its secret (never the secret). */
export const RemoteAgentTokenRecord = RemoteAgentToken.extend({
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type RemoteAgentTokenRecord = z.infer<typeof RemoteAgentTokenRecord>;

/**
 * `<home>/remote-agents.json` (mode 0600): the switch, whether other devices may use
 * tokens, and the token records. Kept out of `settings.json` like `remote-access.json`,
 * so the settings API (reachable from a signed-in remote device) can never switch it on.
 */
export const RemoteAgentAccessFile = z.object({
  schemaVersion: z.literal(1).default(1),
  /** Remote agent access is on: the endpoint accepts tokens at all. */
  enabled: z.boolean().default(false),
  /**
   * "I understand": tokens may be used by other devices. Off means only this
   * computer's loopback may call the endpoint, even while access is on.
   */
  allowRemote: z.boolean().default(false),
  tokens: z.array(RemoteAgentTokenRecord).default([]),
});
export type RemoteAgentAccessFile = z.infer<typeof RemoteAgentAccessFile>;

/**
 * `GET /api/remote-agents`: the switch, the endpoint and the tokens (never their
 * secrets or hashes). Management is loopback-only, so the UI shows it read-only
 * from another device.
 */
export const RemoteAgentStatus = z.object({
  enabled: z.boolean(),
  allowRemote: z.boolean(),
  /** Network access is on, so another device can reach CodeDen at all (§15.1). */
  networkEnabled: z.boolean(),
  /** The MCP endpoint on this computer, e.g. `http://127.0.0.1:4317/remote/mcp`. */
  endpoint: z.string(),
  tokens: z.array(RemoteAgentToken),
});
export type RemoteAgentStatus = z.infer<typeof RemoteAgentStatus>;

/** `PUT /api/remote-agents` (loopback only): change the switch and/or the remote allowance. */
export const SetRemoteAgentAccessRequest = z
  .object({ enabled: z.boolean().optional(), allowRemote: z.boolean().optional() })
  .refine((v) => v.enabled !== undefined || v.allowRemote !== undefined, {
    message: "Say what to change.",
  });
export type SetRemoteAgentAccessRequest = z.infer<typeof SetRemoteAgentAccessRequest>;

/** `POST /api/remote-agents/tokens` (loopback only): mint a labelled, scoped token. */
export const CreateRemoteAgentTokenRequest = z.object({
  label: z.string().trim().min(1).max(REMOTE_AGENT_LABEL_MAX),
  scopes: z.preprocess(
    (value) => (Array.isArray(value) ? [...new Set(value)] : value),
    z.array(RemoteAgentScope).min(1).max(2),
  ),
});
export type CreateRemoteAgentTokenRequest = z.infer<typeof CreateRemoteAgentTokenRequest>;

/** The new token, once: `token` is never stored in plaintext or returned again. */
export const CreateRemoteAgentTokenResponse = z.object({
  token: z.string().startsWith(REMOTE_AGENT_TOKEN_PREFIX),
  record: RemoteAgentToken,
});
export type CreateRemoteAgentTokenResponse = z.infer<typeof CreateRemoteAgentTokenResponse>;

/** What a remote agent did, for the audit trail in the event log. */
export const RemoteAgentAction = z.enum(["approve", "reject", "answer", "message"]);
export type RemoteAgentAction = z.infer<typeof RemoteAgentAction>;

/**
 * Payload of the `remote_agent.action` event: one row per state-changing action a
 * remote token took, naming the token's label as its actor. Reads are not recorded
 * here; a token's `lastUsedAt` covers them.
 */
export const RemoteAgentAudit = z.object({
  /** The token's label at the time (the actor a person sees). */
  actor: z.string().min(1).max(REMOTE_AGENT_LABEL_MAX),
  tokenId: Id,
  action: RemoteAgentAction,
  /** The inbox item acted on (approval or question), when there was one. */
  inboxItemId: Id.nullable(),
  /** The session the action was about, when there was one. */
  targetSessionId: Id.nullable(),
  /** Short outcome (the decision, the message status), never a token or message body. */
  detail: z.string().max(500).nullable(),
});
export type RemoteAgentAudit = z.infer<typeof RemoteAgentAudit>;
