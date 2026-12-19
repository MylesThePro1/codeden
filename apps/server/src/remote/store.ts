import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  type CreateRemoteAgentTokenRequest,
  REMOTE_AGENT_TOKEN_PREFIX,
  RemoteAgentAccessFile,
  type RemoteAgentStatus,
  type RemoteAgentToken,
  type RemoteAgentTokenRecord,
} from "@codeden/contracts";
import { writeJsonFile } from "../json-file";
import { tokensEqual } from "../token";
import { type FileReset, loadUserJsonFile } from "../user-json-file";

/** Owner-only: the file holds the token hashes. */
const FILE_MODE = 0o600;
/** `lastUsedAt` is written to disk at most this often per token. */
const USED_WRITE_MS = 60_000;

function sha256(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A stored record as it is listed: never its hash. */
function toPublic(record: RemoteAgentTokenRecord): RemoteAgentToken {
  const { tokenHash: _hash, ...token } = record;
  return token;
}

/**
 * `<home>/remote-agents.json` (#176): the remote agent switch, the "I understand" flag and the
 * scoped tokens, stored as SHA-256 hashes only. Follows `RemoteAccessStore`: a user file
 * outside `settings.json` (so the settings API can never turn it on), owner-only, reset to
 * defaults with a kept copy when it is damaged. Tokens are minted, listed and revoked only
 * here, behind the local-only routes; the MCP endpoint only verifies them.
 */
export class RemoteAgentStore {
  private data: RemoteAgentAccessFile;
  private readonly usedWritten = new Map<string, number>();

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
    /** Called when a damaged file was kept as a copy and reset (the server reports it). */
    private readonly onReset?: (reset: FileReset) => void,
  ) {
    this.data = this.load();
  }

  get enabled(): boolean {
    return this.data.enabled;
  }

  /** Other devices may use tokens (the explicit "I understand" for a non-loopback caller). */
  get allowRemote(): boolean {
    return this.data.allowRemote;
  }

  tokens(): RemoteAgentToken[] {
    return this.data.tokens.map(toPublic);
  }

  status(caller: { networkEnabled: boolean; endpoint: string }): RemoteAgentStatus {
    return {
      enabled: this.data.enabled,
      allowRemote: this.data.allowRemote,
      networkEnabled: caller.networkEnabled,
      endpoint: caller.endpoint,
      tokens: this.tokens(),
    };
  }

  /** Change the switch and/or the remote allowance. */
  setPolicy(change: { enabled?: boolean; allowRemote?: boolean }): void {
    this.data = {
      ...this.data,
      enabled: change.enabled ?? this.data.enabled,
      allowRemote: change.allowRemote ?? this.data.allowRemote,
    };
    this.save();
  }

  /** Mint a token: the secret is returned once and only its hash is kept. */
  create(input: CreateRemoteAgentTokenRequest): { token: string; record: RemoteAgentToken } {
    const token = `${REMOTE_AGENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const record: RemoteAgentTokenRecord = {
      id: randomUUID(),
      label: input.label,
      scopes: input.scopes,
      tokenHash: sha256(token),
      createdAt: new Date(this.now()).toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    };
    this.data = { ...this.data, tokens: [...this.data.tokens, record] };
    this.save();
    return { token, record: toPublic(record) };
  }

  /** Revoke one token; false when it does not exist or was already revoked. */
  revoke(id: string): boolean {
    const record = this.data.tokens.find((t) => t.id === id);
    if (!record || record.revokedAt) return false;
    const revokedAt = new Date(this.now()).toISOString();
    this.data = {
      ...this.data,
      tokens: this.data.tokens.map((t) => (t.id === id ? { ...t, revokedAt } : t)),
    };
    this.save();
    return true;
  }

  /**
   * The live record for a presented secret, or undefined for unknown and revoked tokens.
   * Notes the use (`lastUsedAt`) at most once a minute per token.
   */
  verify(token: string | undefined): RemoteAgentTokenRecord | undefined {
    if (!token?.startsWith(REMOTE_AGENT_TOKEN_PREFIX)) return undefined;
    const hash = sha256(token);
    const record = this.data.tokens.find((t) => !t.revokedAt && tokensEqual(t.tokenHash, hash));
    if (!record) return undefined;
    const now = this.now();
    const written = this.usedWritten.get(record.id) ?? 0;
    if (record.lastUsedAt === null || now - written >= USED_WRITE_MS) {
      this.usedWritten.set(record.id, now);
      record.lastUsedAt = new Date(now).toISOString();
      this.save();
    }
    return record;
  }

  private load(): RemoteAgentAccessFile {
    const { value, reset } = loadUserJsonFile(this.file, RemoteAgentAccessFile, {
      mode: FILE_MODE,
      now: this.now,
    });
    if (reset) this.onReset?.(reset);
    return value;
  }

  private save(): void {
    writeJsonFile(this.file, this.data, FILE_MODE);
  }
}
