import type { DelegateChild } from "@codeden/contracts";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DelegateChildrenPanel } from "@/components/session/delegate-children-panel";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

function makeChild(n: number, status: string = "running", progress?: string) {
  return {
    session: {
      id: `child-${n}`,
      status,
      title: `Child ${n}`,
      purpose: `Child ${n}`,
      provider: "codex",
      model: "gpt-5",
      progress: progress ? { text: progress, at: "2026-04-01T12:00:00.000Z" } : null,
      limited: false,
    },
    record: {
      id: `d-${n}`,
      parentSessionId: "parent-1",
      group: "g1",
      goal: `Goal ${n}`,
      preset: "editor",
      state: "running",
      corrections: 0,
      stalledLevel: 0,
      approvalNotified: [],
    },
    usage: { costUsd: 0.01 * n },
  };
}

describe("DelegateChildrenPanel", () => {
  it("shows progress only for running and waiting children and preserves child details", async () => {
    const client = createMockClient();
    vi.spyOn(client, "getDelegateChildren").mockResolvedValue([
      {
        ...makeChild(1, "running", "Inspecting the failing test"),
        record: { ...makeChild(1).record, goal: "Fix the bug", resultText: null },
      },
      {
        ...makeChild(2, "waiting", "Waiting for approval"),
        record: { ...makeChild(2).record, goal: "Review permissions", resultText: null },
      },
      {
        ...makeChild(3, "running"),
        record: { ...makeChild(3).record, goal: "No progress available", resultText: null },
      },
      {
        ...makeChild(4, "completed", "Stale progress should be hidden"),
        record: { ...makeChild(4).record, goal: "Completed goal", resultText: "Finished result" },
      },
    ] as unknown as DelegateChild[]);

    renderWithClient(<DelegateChildrenPanel sessionId="parent-1" />, client, {
      withRouter: true,
    });

    expect(await screen.findByText("Inspecting the failing test")).toBeTruthy();
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    expect(screen.queryByText("Stale progress should be hidden")).toBeNull();
    expect(screen.getByText("Fix the bug")).toBeTruthy();
    expect(screen.getByText("Review permissions")).toBeTruthy();
    expect(screen.getByText("No progress available")).toBeTruthy();
    expect(screen.getByText("Finished result")).toBeTruthy();
    expect(screen.getAllByText("Working")).toHaveLength(2);
    expect(screen.getByText("Needs you")).toBeTruthy();
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("$0.01")).toBeTruthy();
    expect(screen.getByText("$0.02")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /open/i })).toHaveLength(4);
  });

  it("caps panel height and scrolls its own overflow when there are several children", async () => {
    const client = createMockClient();
    vi.spyOn(client, "getDelegateChildren").mockResolvedValue(
      [1, 2, 3, 4, 5].map((n) => makeChild(n)) as unknown as DelegateChild[],
    );

    const { container } = renderWithClient(<DelegateChildrenPanel sessionId="parent-1" />, client, {
      withRouter: true,
    });

    for (const n of [1, 2, 3, 4, 5]) {
      expect(await screen.findByText(`Child ${n}`)).toBeTruthy();
    }

    // The panel must be capped so it doesn't push the thread view out of the viewport.
    const root = container.firstElementChild as HTMLElement;
    expect(root).toBeTruthy();
    const hasMaxHeight = Array.from(container.querySelectorAll<HTMLElement>("*")).some(
      (el) => /(^|\s)max-h-/.test(el.className ?? "") || el.style.maxHeight !== "",
    );
    expect(hasMaxHeight).toBe(true);

    // The list must scroll its own overflow instead of stretching the page.
    const scrolls = Array.from(container.querySelectorAll<HTMLElement>("*")).some((el) =>
      /(^|\s)(overflow-y-auto|overflow-auto|overflow-y-scroll|overflow-scroll)(\s|$)/.test(
        el.className ?? "",
      ),
    );
    expect(scrolls).toBe(true);
  });
});
