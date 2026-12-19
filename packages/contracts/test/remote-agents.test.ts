import { describe, expect, it } from "vitest";
import {
  CreateRemoteAgentTokenRequest,
  CreateRemoteAgentTokenResponse,
  RemoteAgentAccessFile,
  RemoteAgentAudit,
  RemoteAgentStatus,
  RemoteAgentToken,
  RemoteAgentTokenRecord,
  remoteAgentAllows,
  SetRemoteAgentAccessRequest,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: T) =>
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

const token: RemoteAgentToken = {
  id: "t1",
  label: "phone-claude",
  scopes: ["read", "control"],
  createdAt: "2026-12-16T09:00:00.000Z",
  lastUsedAt: null,
  revokedAt: null,
};

const status: RemoteAgentStatus = {
  enabled: true,
  allowRemote: true,
  networkEnabled: true,
  endpoint: "http://127.0.0.1:4317/remote/mcp",
  tokens: [token],
};

describe("remote agent token contracts", () => {
  it("round-trips the token, status, request and audit shapes", () => {
    roundTrip(RemoteAgentToken, token);
    roundTrip(RemoteAgentTokenRecord, {
      ...token,
      tokenHash: "a".repeat(64),
    });
    roundTrip(RemoteAgentStatus, status);
    roundTrip(SetRemoteAgentAccessRequest, { enabled: true });
    roundTrip(SetRemoteAgentAccessRequest, { allowRemote: false });
    roundTrip(CreateRemoteAgentTokenRequest, { label: "phone", scopes: ["read"] });
    roundTrip(CreateRemoteAgentTokenResponse, { token: "cda_secret", record: token });
    roundTrip(RemoteAgentAudit, {
      actor: "phone-claude",
      tokenId: "t1",
      action: "approve",
      inboxItemId: "inbox:1",
      targetSessionId: "s1",
      detail: "allow_once",
    });
  });

  it("starts off, with no tokens", () => {
    expect(RemoteAgentAccessFile.parse({})).toEqual({
      schemaVersion: 1,
      enabled: false,
      allowRemote: false,
      tokens: [],
    });
  });

  it("normalises a new token's label and scopes", () => {
    expect(
      CreateRemoteAgentTokenRequest.parse({
        label: "  phone-claude  ",
        scopes: ["read", "read", "control"],
      }),
    ).toEqual({ label: "phone-claude", scopes: ["read", "control"] });
    expect(CreateRemoteAgentTokenRequest.safeParse({ label: " ", scopes: ["read"] }).success).toBe(
      false,
    );
    expect(CreateRemoteAgentTokenRequest.safeParse({ label: "x", scopes: [] }).success).toBe(false);
    expect(CreateRemoteAgentTokenRequest.safeParse({ label: "x", scopes: ["admin"] }).success).toBe(
      false,
    );
  });

  it("keeps only hashes in the stored file and rejects anything else", () => {
    const record = RemoteAgentTokenRecord.safeParse({ ...token, tokenHash: "cda_plaintext" });
    expect(record.success).toBe(false);
    expect(SetRemoteAgentAccessRequest.safeParse({}).success).toBe(false);
    expect(RemoteAgentToken.safeParse({ ...token, scopes: [] }).success).toBe(false);
  });

  it("lets control read, but never lets read control", () => {
    expect(remoteAgentAllows(["read"], "read")).toBe(true);
    expect(remoteAgentAllows(["read"], "control")).toBe(false);
    expect(remoteAgentAllows(["control"], "read")).toBe(true);
    expect(remoteAgentAllows(["control"], "control")).toBe(true);
  });
});
