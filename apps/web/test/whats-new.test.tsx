import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WhatsNewDialog } from "@/components/shell/whats-new-dialog";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

describe("WhatsNewDialog", () => {
  it("lists every release with its own heading and notes", async () => {
    const client = createMockClient();
    vi.spyOn(client.updates, "notes").mockResolvedValue({
      version: "0.13.3",
      body: null,
      url: "https://example.test/CHANGELOG.md",
      releases: [
        { version: "0.13.3", date: "2026-12-18", body: "Newest note" },
        { version: "0.13.2-mine.1", date: null, body: "Fork note" },
      ],
    });
    renderWithClient(<WhatsNewDialog version="0.13.3" open onOpenChange={() => {}} />, client);

    const releases = await screen.findAllByTestId("whats-new-release");
    expect(releases.map((release) => release.querySelector("h3")?.textContent)).toEqual([
      "0.13.3 · 18 Dec 2026",
      "0.13.2-mine.1",
    ]);
    expect(await screen.findByText(/Newest note/)).toBeTruthy();
    expect(await screen.findByText(/Fork note/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Full changelog/ })).toBeTruthy();
  });

  it("keeps the offered version's own notes when there is no list", async () => {
    const client = createMockClient();
    vi.spyOn(client.updates, "notes").mockResolvedValue({
      version: "0.13.2",
      body: "Only this version's notes",
      url: "https://example.test/releases/tag/v0.13.2",
    });
    renderWithClient(<WhatsNewDialog version="0.13.2" open onOpenChange={() => {}} />, client);

    expect(await screen.findByText(/Only this version's notes/)).toBeTruthy();
    expect(screen.queryByTestId("whats-new-release")).toBeNull();
    expect(screen.getByRole("link", { name: /Release page/ })).toBeTruthy();
  });
});
