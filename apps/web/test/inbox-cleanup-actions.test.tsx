import type { InboxItem, Session } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CleanupFailedActions } from "@/components/inbox/cleanup-failed-actions";
import { Button } from "@/components/ui/button";
import { createMockClient } from "@/lib/api/mock";
import { sessions as fixtureSessions } from "@/lib/api/mock/fixtures/sessions";
import { renderWithClient } from "./utils";

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  }),
);
vi.mock("sonner", () => ({ toast }));

const item: InboxItem = {
  id: "inbox:s-deps:worktree-cleanup",
  kind: "cleanup_failed",
  status: "open",
  priority: "normal",
  notify: "failure",
  title: "Couldn't remove the worktree: Deps tidy",
  body: "Runner command workspace.remove timed out\n\nAttempt 2 of 3 failed.",
  projectId: "p1",
  sessionId: "s-deps",
  threadId: null,
  itemId: null,
  requestId: null,
  issue: null,
  pr: null,
  automationRunId: null,
  attempts: 2,
  createdAt: "2026-12-13T10:00:00.000Z",
  updatedAt: "2026-12-13T10:00:00.000Z",
  resolvedAt: null,
  resolution: null,
};

/** A mock client whose snapshot session carries the persisted cleanup state (#128). */
function clientWithCleanup(cleanup: NonNullable<Session["workspace"]>["cleanup"]) {
  const client = createMockClient();
  const original = client.getSnapshot.bind(client);
  vi.spyOn(client, "getSnapshot").mockImplementation(async () => {
    const snapshot = await original();
    return {
      ...snapshot,
      sessions: snapshot.sessions.map((s) =>
        s.id === "s-deps" ? { ...s, workspace: { ...s.workspace, cleanup } } : s,
      ),
    };
  });
  return client;
}

describe("CleanupFailedActions (#128)", () => {
  it("shows attempt and next retry from the session's real cleanup state", async () => {
    const nextRetryAt = new Date(Date.now() + 15 * 60_000).toISOString();
    const client = clientWithCleanup({
      attempts: 2,
      nextRetryAt,
      lastError: "Runner command workspace.remove timed out",
    });
    expect(fixtureSessions.some((s) => s.id === "s-deps")).toBe(true);
    renderWithClient(
      <CleanupFailedActions
        item={item}
        busy={false}
        dismissButton={<Button variant="ghost">Dismiss</Button>}
      />,
      client,
    );

    const state = await screen.findByTestId("cleanup-state");
    expect(state.textContent).toMatch(/attempt 2 failed/i);
    expect(state.textContent).toMatch(/Next try in 1[45] min/);
    expect(screen.getByRole("button", { name: /Retry now/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Cancel/ })).toBeTruthy();
  });

  it("Retry now archives at once; Cancel stops automatic retries", async () => {
    const nextRetryAt = new Date(Date.now() + 15 * 60_000).toISOString();
    const client = clientWithCleanup({
      attempts: 1,
      nextRetryAt,
      lastError: "Runner command workspace.remove timed out",
    });
    const archive = vi.spyOn(client, "archiveSession");
    const cancel = vi.spyOn(client, "cancelWorktreeRemoval");
    renderWithClient(
      <CleanupFailedActions
        item={item}
        busy={false}
        dismissButton={<Button variant="ghost">Dismiss</Button>}
      />,
      client,
    );
    await screen.findByTestId("cleanup-state");

    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("s-deps"));

    fireEvent.click(screen.getByRole("button", { name: /Retry now/ }));
    await waitFor(() => expect(archive).toHaveBeenCalledWith("s-deps", { force: false }));
  });

  it("says retries stopped when attempts are exhausted, and cancelled when cancelled", async () => {
    const client = clientWithCleanup({
      attempts: 3,
      lastError: "Runner command workspace.remove timed out",
    });
    const view = renderWithClient(
      <CleanupFailedActions
        item={item}
        busy={false}
        dismissButton={<Button variant="ghost">Dismiss</Button>}
      />,
      client,
    );
    const state = await screen.findByTestId("cleanup-state");
    expect(state.textContent).toMatch(/Failed after 3 attempts/);
    expect(state.textContent).toMatch(/automatic retries have stopped/);
    view.unmount();

    const cancelledClient = clientWithCleanup({
      attempts: 1,
      lastError: "Runner command workspace.remove timed out",
      cancelled: true,
    });
    renderWithClient(
      <CleanupFailedActions
        item={item}
        busy={false}
        dismissButton={<Button variant="ghost">Dismiss</Button>}
      />,
      cancelledClient,
    );
    const cancelledState = await screen.findByTestId("cleanup-state");
    expect(cancelledState.textContent).toMatch(/Removal cancelled/);
    expect(screen.queryByRole("button", { name: /^Cancel$/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Retry now/ })).toBeTruthy();
  });
});
