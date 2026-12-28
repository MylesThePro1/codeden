import type { ProviderInfo } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FreeAgentsSettings } from "@/components/settings/free-agents";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const free = (id: string) => ({
  id,
  label: id,
  efforts: [],
  isDefault: false,
  free: true,
  dataPolicy: { training: "no", retention: "none" },
});

/** The page with Go's models on Pi only, as for someone who runs OpenCode Go there. */
async function open() {
  const client = createMockClient();
  const snapshot = await client.getSnapshot();
  const base = snapshot.runner.providers[0] as ProviderInfo;
  const provider = (id: string, models: string[]) =>
    ({ ...base, id, displayName: id, models: models.map(free) }) as unknown as ProviderInfo;
  vi.spyOn(client, "getSnapshot").mockResolvedValue({
    ...snapshot,
    runner: {
      ...snapshot.runner,
      providers: [
        provider("opencode", ["opencode/deepseek-v4.1-flash-free"]),
        provider("pi", ["opencode-go/beam-contributor"]),
        provider("freebuff", ["freebuff"]),
      ],
    },
  });
  const update = vi.spyOn(client, "updateSettings");
  renderWithClient(<FreeAgentsSettings />, client);
  return { update };
}

it("finds OpenCode Go on Pi when OpenCode itself doesn't have it", async () => {
  await open();
  const row = await screen.findByTestId("free-agent-opencode-go");
  await waitFor(() => expect(row.textContent).toContain("1 free model"));
});

it("turns automatic sending on for one agent, off until then", async () => {
  const { update } = await open();
  const row = await screen.findByTestId("free-agent-freebuff");
  const toggle = within(row).getByRole("switch", { name: "Send to Freebuff automatically" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({ providers: { automaticSend: ["freebuff"] } }),
  );
});

it("labels Freebuff and Capy honestly and shows their logos, without a fake app chats section", async () => {
  await open();
  const freebuff = await screen.findByTestId("free-agent-freebuff");
  expect(within(freebuff).getByText(/you send each message in the Freebuff app/i)).toBeTruthy();
  expect(freebuff.querySelector('svg[data-provider-logo="freebuff"]')).not.toBeNull();
  const capy = await screen.findByTestId("free-agent-capy");
  expect(within(capy).getByText(/Particle-1 runs by itself through Capy's API/i)).toBeTruthy();
  expect(capy.querySelector('svg[data-provider-logo="capy"]')).not.toBeNull();
  expect(screen.queryByText(/app chats/i)).toBeNull();
});
