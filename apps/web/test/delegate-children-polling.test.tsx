import type { DelegateChild } from "@codeden/contracts";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockClient } from "@/lib/api/mock";
import { useDelegateChildren } from "@/lib/queries";
import { renderWithClient } from "./utils";

function makeChild(n: number, state: "running" | "done" | "delivered"): DelegateChild {
  return {
    session: {
      id: `child-${n}`,
      status: "running",
      title: `Child ${n}`,
      purpose: `Child ${n}`,
      provider: "codex",
      model: "gpt-5",
    },
    record: {
      id: `d-${n}`,
      delegationId: `del-${n}`,
      parentSessionId: "parent-1",
      group: "g1",
      goal: `Goal ${n}`,
      preset: "editor",
      state,
      corrections: 0,
      stalledLevel: 0,
      approvalNotified: [],
    },
    usage: { costUsd: 0.01 * n },
  } as unknown as DelegateChild;
}

function Probe({ sessionId }: { sessionId: string }) {
  useDelegateChildren(sessionId);
  return null;
}

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useDelegateChildren polling (#515)", () => {
  it("stops refetching once every child record is delivered", async () => {
    const client = createMockClient();
    const spy = vi
      .spyOn(client, "getDelegateChildren")
      .mockResolvedValue([makeChild(1, "delivered"), makeChild(2, "delivered")]);

    renderWithClient(<Probe sessionId="parent-1" />, client);
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);

    await settle(30_000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("keeps polling while any child is still running or done", async () => {
    for (const pending of ["running", "done"] as const) {
      const client = createMockClient();
      const spy = vi
        .spyOn(client, "getDelegateChildren")
        .mockResolvedValue([makeChild(1, "delivered"), makeChild(2, pending)]);

      const view = renderWithClient(<Probe sessionId="parent-1" />, client);
      await settle();
      expect(spy).toHaveBeenCalledTimes(1);

      await settle(3_000);
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
      view.unmount();
    }
  });

  it("keeps polling a session that has no children yet so the first child appears", async () => {
    const client = createMockClient();
    const spy = vi.spyOn(client, "getDelegateChildren").mockResolvedValue([]);

    renderWithClient(<Probe sessionId="parent-1" />, client);
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);

    await settle(6_000);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("picks up a later delegation when refetched after the first one was delivered", async () => {
    const client = createMockClient();
    const spy = vi
      .spyOn(client, "getDelegateChildren")
      .mockResolvedValueOnce([makeChild(1, "delivered")])
      .mockResolvedValue([makeChild(1, "delivered"), makeChild(2, "running")]);

    const { queryClient } = renderWithClient(<Probe sessionId="parent-1" />, client);
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["delegate-children", "parent-1"] });
    });
    expect(spy).toHaveBeenCalledTimes(2);

    // The new child is running, so polling resumes.
    await settle(3_000);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
