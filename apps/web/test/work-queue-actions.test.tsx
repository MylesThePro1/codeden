import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMockClient } from "@/lib/api/mock";
import { WorkQueuePage } from "@/routes/work-queue";
import { renderWithClient } from "./utils";

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  }),
);
vi.mock("sonner", () => ({ toast }));

describe("Work queue row actions", () => {
  it("sends an entry to the PM once and says so", async () => {
    const client = createMockClient();
    const send = vi.spyOn(client.github, "sendToPm");
    renderWithClient(<WorkQueuePage />, client, { withRouter: true });
    const [button] = await screen.findAllByTestId("work-queue-send-to-pm");
    fireEvent.click(button as HTMLElement);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      projectId: expect.any(String),
      kind: expect.stringMatching(/^(issue|pr)$/),
      number: expect.any(Number),
    });
    await screen.findAllByText("Sent to PM");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button as HTMLElement);
    expect(send).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("Sent to the PM", expect.anything());
  });

  it("shows the server's reason when an action fails", async () => {
    const client = createMockClient();
    vi.spyOn(client.github, "startFactoryItem").mockRejectedValue(
      new Error("Factory is off for this project"),
    );
    renderWithClient(<WorkQueuePage />, client, { withRouter: true });
    const enabled = (await screen.findAllByTestId("work-queue-start-factory")).find(
      (b) => !(b as HTMLButtonElement).disabled,
    );
    expect(enabled).toBeTruthy();
    fireEvent.click(enabled as HTMLElement);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't start factory work", {
        description: "Factory is off for this project",
      }),
    );
  });
});
