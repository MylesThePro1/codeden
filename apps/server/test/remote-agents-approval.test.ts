import {
  CreateRemoteAgentTokenResponse,
  type InboxItem,
  StartSessionResponse,
} from "@codeden/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

/**
 * An approval decided by a remote agent token goes through the same inbox rail as the
 * owner's own: the session gets the decision, the item records who acted, and the audit
 * event names the token.
 */
describe("a remote agent approving work", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
  });

  afterAll(async () => {
    await h?.close();
  });

  it("resolves the inbox approval through the existing rail, attributed to the token", async () => {
    await h.api("PUT", "/remote-agents", { enabled: true });
    const created = CreateRemoteAgentTokenResponse.parse(
      (await h.api("POST", "/remote-agents/tokens", { label: "phone-claude", scopes: ["control"] }))
        .body,
    );

    const started = StartSessionResponse.parse(
      (
        await h.api("POST", "/sessions", {
          projectId: h.projectId,
          provider: "fake",
          purpose: "Approve remotely",
          input: { text: "hello [approval]" },
        })
      ).body,
    );
    if (started.status !== "started") throw new Error(`not started: ${started.status}`);
    const sessionId = started.sessionId;

    const approval = await waitUntil(() => {
      const items = h.server.services.inbox.list({ sessionId, status: "open" });
      return items.find((i) => i.kind === "approval");
    });

    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${h.server.url}/remote/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${created.token}` } },
      }),
    );
    const result = await client.callTool({
      name: "resolve_approval",
      arguments: { inboxItemId: approval.id, decision: "allow_once" },
    });
    expect(result.isError).toBeFalsy();
    await client.close();

    await waitUntil(async () =>
      (await h.detail(sessionId)).session.status === "idle" ? true : undefined,
    );
    const resolved = h.server.services.inbox.get(approval.id) as InboxItem;
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolution).toMatchObject({ decidedBy: "remote", actor: "phone-claude" });

    const audit = h.server.store
      .listAfter(0)
      .filter((e) => e.type === "remote_agent.action")
      .map((e) => e.payload);
    expect(audit).toEqual([
      expect.objectContaining({
        actor: "phone-claude",
        tokenId: created.record.id,
        action: "approve",
        inboxItemId: approval.id,
        targetSessionId: sessionId,
        detail: "allow_once",
      }),
    ]);
  });
});
