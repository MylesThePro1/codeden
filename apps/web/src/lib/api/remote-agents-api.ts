import {
  CreateRemoteAgentTokenRequest,
  CreateRemoteAgentTokenResponse,
  RemoteAgentStatus,
  type SetRemoteAgentAccessRequest,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/** Remote-agent MCP access and its loopback-managed, scoped tokens. */
export interface RemoteAgentsApi {
  status(): Promise<RemoteAgentStatus>;
  setPolicy(request: SetRemoteAgentAccessRequest): Promise<RemoteAgentStatus>;
  /** The token secret is returned only from this call. */
  createToken(request: CreateRemoteAgentTokenRequest): Promise<CreateRemoteAgentTokenResponse>;
  revokeToken(id: string): Promise<RemoteAgentStatus>;
}

export function httpRemoteAgentsApi(http: Fetcher): RemoteAgentsApi {
  const parseStatus = (value: unknown) => RemoteAgentStatus.parse(value);
  return {
    status: () => http.get("/remote-agents", parseStatus),
    setPolicy: (request) => http.call("PUT", "/remote-agents", request, parseStatus),
    createToken: (request) =>
      http.post("/remote-agents/tokens", CreateRemoteAgentTokenRequest.parse(request), (value) =>
        CreateRemoteAgentTokenResponse.parse(value),
      ),
    revokeToken: (id) =>
      http.call(
        "DELETE",
        `/remote-agents/tokens/${encodeURIComponent(id)}`,
        undefined,
        parseStatus,
      ),
  };
}

/** In-memory remote-agent settings and tokens for the UI mock client. */
export function mockRemoteAgentsApi(): RemoteAgentsApi {
  let status: RemoteAgentStatus = {
    enabled: false,
    allowRemote: false,
    networkEnabled: true,
    endpoint: "http://127.0.0.1:4317/remote/mcp",
    tokens: [],
  };
  return {
    status: async () => structuredClone(status),
    setPolicy: async (request) => {
      status = { ...status, ...request };
      return structuredClone(status);
    },
    createToken: async (request) => {
      const record = {
        id: crypto.randomUUID(),
        label: request.label,
        scopes: request.scopes,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        revokedAt: null,
      };
      status = { ...status, tokens: [...status.tokens, record] };
      return { token: `cda_${crypto.randomUUID().replaceAll("-", "")}`, record };
    },
    revokeToken: async (id) => {
      status = {
        ...status,
        tokens: status.tokens.map((token) =>
          token.id === id ? { ...token, revokedAt: new Date().toISOString() } : token,
        ),
      };
      return structuredClone(status);
    },
  };
}
