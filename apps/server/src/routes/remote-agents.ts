import {
  CreateRemoteAgentTokenRequest,
  CreateRemoteAgentTokenResponse,
  SetRemoteAgentAccessRequest,
} from "@codeden/contracts";
import { type Context, Hono } from "hono";
import type { NetworkAccess } from "../network/access";
import type { RemoteAgentStore } from "../remote/store";
import { isRemoteRequest } from "../security";
import { forbidden, notFound } from "../services/errors";
import { jsonBody } from "./validate";

export interface RemoteAgentRouteContext {
  store: RemoteAgentStore;
  network: NetworkAccess;
}

/** Minting, listing and revoking tokens is for this computer only (like network management). */
function requireLocal(c: Context): void {
  if (isRemoteRequest(c)) {
    throw forbidden("Remote agent tokens can only be managed on the computer running CodeDen.");
  }
}

/**
 * `/api/remote-agents` (#176): the switch and the scoped tokens for external agents.
 * Every route is loopback-only: a signed-in remote device (or a token itself) can never mint,
 * list or revoke a token, so tokens can't grow their own access.
 */
export function remoteAgentRoutes(ctx: RemoteAgentRouteContext) {
  const { store, network } = ctx;
  const status = () =>
    store.status({
      networkEnabled: network.enabled,
      endpoint: `http://127.0.0.1:${network.port}/remote/mcp`,
    });
  return new Hono()
    .get("/", (c) => {
      requireLocal(c);
      return c.json(status());
    })
    .put("/", jsonBody(SetRemoteAgentAccessRequest), (c) => {
      requireLocal(c);
      store.setPolicy(c.req.valid("json"));
      return c.json(status());
    })
    .post("/tokens", jsonBody(CreateRemoteAgentTokenRequest), (c) => {
      requireLocal(c);
      const created = store.create(c.req.valid("json"));
      return c.json(CreateRemoteAgentTokenResponse.parse(created), 201);
    })
    .delete("/tokens/:id", (c) => {
      requireLocal(c);
      if (!store.revoke(c.req.param("id"))) throw notFound("No such token");
      return c.json(status());
    });
}
