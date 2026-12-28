import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GitBar } from "@/components/workbench/git-bar";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

describe("GitBar stash menu", () => {
  it("opens the stash list and drops a stash after confirmation", async () => {
    const client = createMockClient();
    vi.spyOn(client, "gitStatus").mockResolvedValue({
      branch: "main",
      ahead: 0,
      behind: 0,
      files: [{ path: "a.txt", status: "M" }],
      baseBranch: null,
    } as never);
    vi.spyOn(client, "gitStashes").mockResolvedValue({
      stashes: [
        {
          index: 0,
          sha: "abcdef1234",
          message: "On main: my stash",
          createdAt: new Date().toISOString(),
        },
      ],
    } as never);
    const stashSpy = vi.spyOn(client, "gitStash").mockResolvedValue({ stashes: [] } as never);

    renderWithClient(<GitBar sessionId="s1" title="t" />, client);

    await waitFor(() => expect(screen.queryByText("Stash")).not.toBeNull());
    fireEvent.click(screen.getByText("Stash"));

    await waitFor(() => expect(screen.queryByText("On main: my stash")).not.toBeNull());
    expect(screen.queryByText("abcdef1")).not.toBeNull();

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByText("Drop"));
    await waitFor(() => expect(stashSpy).toHaveBeenCalled());
    expect(stashSpy).toHaveBeenCalledWith("s1", { action: "drop", index: 0 });
    confirm.mockRestore();
  });

  it("shows Stash changes when there are uncommitted changes", async () => {
    const client = createMockClient();
    vi.spyOn(client, "gitStatus").mockResolvedValue({
      branch: "main",
      ahead: 0,
      behind: 0,
      files: [{ path: "a.txt", status: "M" }],
      baseBranch: null,
    } as never);
    vi.spyOn(client, "gitStashes").mockResolvedValue({ stashes: [] } as never);

    renderWithClient(<GitBar sessionId="s2" title="t" />, client);

    await waitFor(() => expect(screen.queryByText("Stash changes")).not.toBeNull());
  });
});
