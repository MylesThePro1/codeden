import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AddAcpAgent } from "@/components/settings/acp-agents";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const entry = {
  id: "auggie",
  name: "Auggie CLI",
  version: "1.3.1",
  description: "An agent from the registry",
  license: "proprietary",
  command: "npx",
  args: ["-y", "@augmentcode/auggie@1.3.1", "--acp"],
  distribution: "npx" as const,
};

async function openRegistry() {
  const client = createMockClient();
  vi.spyOn(client, "getAcpRegistry").mockResolvedValue({
    agents: [
      entry,
      { ...entry, id: "claude", name: "Claude ACP" },
      { ...entry, id: "bob", name: "Bob", description: "Another agent" },
    ],
  });
  const update = vi.spyOn(client, "updateSettings");
  renderWithClient(<AddAcpAgent />, client);
  fireEvent.click(screen.getByRole("button", { name: /add acp agent/i }));
  fireEvent.click(screen.getByRole("button", { name: /browse registry/i }));
  return { client, update };
}

it("lists registry agents, marks ones already added and searches them", async () => {
  await openRegistry();
  const auggie = await screen.findByTestId("acp-registry-auggie");
  const claude = screen.getByTestId("acp-registry-claude");
  await waitFor(() =>
    expect(
      (within(claude).getByRole("button", { name: /already added/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true),
  );
  expect(
    (within(auggie).getByRole("button", { name: /pick/i }) as HTMLButtonElement).disabled,
  ).toBe(false);

  fireEvent.change(screen.getByLabelText("Search registry agents"), { target: { value: "bob" } });
  expect(screen.queryByTestId("acp-registry-auggie")).toBeNull();
  expect(screen.getByTestId("acp-registry-bob")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Search registry agents"), { target: { value: "zzz" } });
  expect(screen.getByText(/no agents match/i)).toBeTruthy();
});

it("picks an entry to pre-fill the form, editable and saved without running anything", async () => {
  const { update } = await openRegistry();
  const auggie = await screen.findByTestId("acp-registry-auggie");
  fireEvent.click(within(auggie).getByRole("button", { name: /pick/i }));

  expect((screen.getByLabelText("Id") as HTMLInputElement).value).toBe("auggie");
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Auggie CLI");
  expect((screen.getByLabelText("Command") as HTMLInputElement).value).toBe("npx");
  expect((screen.getByLabelText("Arguments") as HTMLTextAreaElement).value).toBe(
    "-y\n@augmentcode/auggie@1.3.1\n--acp",
  );

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "My Auggie" } });
  fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({
      providers: {
        acpAgents: [
          {
            id: "auggie",
            label: "My Auggie",
            command: "npx",
            args: ["-y", "@augmentcode/auggie@1.3.1", "--acp"],
            envKeys: [],
          },
        ],
      },
    }),
  );
});

it("shows an error when the registry can't be loaded", async () => {
  const client = createMockClient();
  vi.spyOn(client, "getAcpRegistry").mockRejectedValue(new Error("registry unavailable"));
  renderWithClient(<AddAcpAgent />, client);
  fireEvent.click(screen.getByRole("button", { name: /add acp agent/i }));
  fireEvent.click(screen.getByRole("button", { name: /browse registry/i }));
  expect(await screen.findByText(/couldn't load the acp registry/i)).toBeTruthy();
});
