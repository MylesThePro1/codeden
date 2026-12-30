import type {
  CreateRemoteAgentTokenRequest,
  CreateRemoteAgentTokenResponse,
  RemoteAgentStatus,
  SetRemoteAgentAccessRequest,
} from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RemoteAgentsSettings } from "@/components/settings/remote-agents";
import { ApiRequestError } from "@/lib/api";
import type { CodeDenClient } from "@/lib/api/client";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const createdAt = "2026-11-07T10:00:00.000Z";
const baseStatus: RemoteAgentStatus = {
  enabled: false,
  allowRemote: false,
  networkEnabled: false,
  endpoint: "http://127.0.0.1:4317/remote/mcp",
  tokens: [
    {
      id: "token-1",
      label: "laptop",
      scopes: ["read"],
      createdAt,
      lastUsedAt: null,
      revokedAt: null,
    },
  ],
};

function testClient(initial: RemoteAgentStatus = baseStatus) {
  const client = createMockClient();
  let status = structuredClone(initial);
  const api = {
    status: vi.fn(async () => structuredClone(status)),
    setPolicy: vi.fn(async (request: SetRemoteAgentAccessRequest) => {
      status = { ...status, ...request };
      return structuredClone(status);
    }),
    createToken: vi.fn(async (request: CreateRemoteAgentTokenRequest) => {
      const response: CreateRemoteAgentTokenResponse = {
        token: "cda_one-time-secret",
        record: {
          id: "token-2",
          label: request.label,
          scopes: request.scopes,
          createdAt,
          lastUsedAt: null,
          revokedAt: null,
        },
      };
      status = { ...status, tokens: [...status.tokens, response.record] };
      return response;
    }),
    revokeToken: vi.fn(async (id: string) => {
      status = {
        ...status,
        tokens: status.tokens.map((token) =>
          token.id === id ? { ...token, revokedAt: createdAt } : token,
        ),
      };
      return structuredClone(status);
    }),
  };
  Object.assign(client, { remoteAgents: api });
  return { client: client as CodeDenClient, api };
}

describe("Settings > Connections > Remote agents", () => {
  it("shows the endpoint, metadata, and updates policy with current values", async () => {
    const { client, api } = testClient();
    renderWithClient(<RemoteAgentsSettings />, client);

    expect(await screen.findByText(baseStatus.endpoint)).toBeTruthy();
    expect(screen.getByText("laptop")).toBeTruthy();
    expect(within(screen.getByTestId("remote-agent-token-list")).getByText("Read")).toBeTruthy();
    expect(screen.getByTestId("remote-agent-token-list").textContent).toContain("Last used Never");
    expect(screen.getByRole("link", { name: /client setup guide/i }).getAttribute("href")).toBe(
      "https://github.com/MylesThePro1/codeden/blob/main/docs/remote-agents.md",
    );

    fireEvent.click(screen.getByRole("switch", { name: "Enable remote agent access" }));
    await waitFor(() =>
      expect(api.setPolicy).toHaveBeenLastCalledWith({ enabled: true, allowRemote: false }),
    );
    fireEvent.click(screen.getByRole("switch", { name: "Allow other devices to use tokens" }));
    await waitFor(() =>
      expect(api.setPolicy).toHaveBeenLastCalledWith({ enabled: true, allowRemote: true }),
    );
    expect(
      (
        await screen.findByRole("switch", { name: "Allow other devices to use tokens" })
      ).getAttribute("data-state"),
    ).toBe("checked");
  });

  it("creates a scoped token, displays its secret once, refreshes metadata, and revokes it", async () => {
    const { client, api } = testClient();
    renderWithClient(<RemoteAgentsSettings />, client);

    fireEvent.change(await screen.findByRole("textbox", { name: "Token label" }), {
      target: { value: "phone-agent" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Control" }));
    const readScope = screen.getByRole("checkbox", { name: "Read" });
    expect((readScope as HTMLInputElement).checked).toBe(true);
    expect((readScope as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    expect(await screen.findByText("cda_one-time-secret")).toBeTruthy();
    expect(screen.getByText(/save it now.*won't be shown again/i)).toBeTruthy();
    expect(api.createToken).toHaveBeenCalledWith({
      label: "phone-agent",
      scopes: ["read", "control"],
    });
    const list = screen.getByTestId("remote-agent-token-list");
    expect(within(list).getByText("phone-agent")).toBeTruthy();
    expect(within(list).queryByText("cda_one-time-secret")).toBeNull();
    expect(api.status).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Refresh tokens" }));
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("cda_one-time-secret")).toBeNull();

    fireEvent.click(within(list).getByRole("button", { name: "Revoke phone-agent" }));
    await waitFor(() => expect(api.revokeToken).toHaveBeenCalledWith("token-2"));
    expect(await within(list).findByText("Revoked")).toBeTruthy();
    expect(
      within(list).getByText("phone-agent").closest("li")?.classList.contains("opacity-50"),
    ).toBe(true);
    expect(within(list).queryByRole("button", { name: "Revoke phone-agent" })).toBeNull();
  });

  it("shows the server's loopback-only refusal message without crashing", async () => {
    const { client, api } = testClient();
    api.status.mockRejectedValue(
      new ApiRequestError(
        403,
        "forbidden",
        "Remote agent tokens can only be managed on the computer running CodeDen.",
      ),
    );
    renderWithClient(<RemoteAgentsSettings />, client);
    expect(
      await screen.findByText(
        "Remote agent tokens can only be managed on the computer running CodeDen.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Enable remote agent access" })).toBeNull();
  });
});
