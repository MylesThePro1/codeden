import type { DelegateChild } from "@codeden/contracts";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DelegateChildrenPanel } from "@/components/session/delegate-children-panel";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

function makeChild(n: number) {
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
  it("caps panel height and scrolls its own overflow when there are several children", async () => {
    const client = createMockClient();
    vi.spyOn(client, "getDelegateChildren").mockResolvedValue(
      [1, 2, 3, 4, 5].map(makeChild) as unknown as DelegateChild[],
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
