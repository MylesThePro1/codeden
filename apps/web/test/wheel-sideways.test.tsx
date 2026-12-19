import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FollowupChips } from "@/components/thread/followup-chips";
import { sessions } from "@/lib/api/mock/fixtures/sessions";
import type { OpenFollowup } from "@/lib/transcript/timeline";
import { wheelToSideways } from "@/lib/wheel-sideways";
import { renderWithClient } from "./utils";

// A row 100px wide with 300px of chips: it can scroll 0..200.
const row = (scrollLeft: number) => ({ scrollLeft, scrollWidth: 300, clientWidth: 100 });
const wheel = (deltaY: number, more: Partial<WheelEvent> = {}) => ({
  deltaX: 0,
  deltaY,
  deltaMode: 0,
  ctrlKey: false,
  ...more,
});

describe("wheelToSideways", () => {
  it("moves the row by a vertical wheel turn while it can still move that way", () => {
    expect(wheelToSideways(wheel(40), row(0))).toBe(40);
    expect(wheelToSideways(wheel(-40), row(120))).toBe(-40);
  });

  it("lets the event through at the end it would move towards", () => {
    expect(wheelToSideways(wheel(40), row(200))).toBeNull();
    expect(wheelToSideways(wheel(40), row(199.6))).toBeNull();
    expect(wheelToSideways(wheel(-40), row(0))).toBeNull();
    expect(wheelToSideways(wheel(40), { scrollLeft: 0, scrollWidth: 100, clientWidth: 100 })).toBe(
      null,
    );
  });

  it("leaves horizontal gestures and pinch zoom alone", () => {
    expect(wheelToSideways(wheel(10, { deltaX: 30 }), row(50))).toBeNull();
    expect(wheelToSideways(wheel(40, { ctrlKey: true }), row(50))).toBeNull();
  });

  it("converts lines and pages to pixels", () => {
    expect(wheelToSideways(wheel(3, { deltaMode: 1 }), row(0))).toBe(48);
    expect(wheelToSideways(wheel(1, { deltaMode: 2 }), row(0))).toBe(100);
  });
});

describe("FollowupChips row", () => {
  const session = sessions.find((s) => s.id === "s-pm-storefront");
  if (!session) throw new Error("no fixture session");
  const followups: OpenFollowup[] = [
    { key: "i1:0", suggestion: { prompt: "First follow-up", label: "First" } },
    { key: "i1:1", suggestion: { prompt: "Second follow-up", label: "Second" } },
  ];

  const renderRow = () => {
    renderWithClient(<FollowupChips session={session} followups={followups} />);
    const rowEl = screen.getByTestId("followup-row");
    Object.defineProperties(rowEl, {
      scrollWidth: { value: 300, configurable: true },
      clientWidth: { value: 100, configurable: true },
      scrollLeft: { value: 0, writable: true, configurable: true },
    });
    return rowEl;
  };

  it("keeps the chips in one horizontal scroller", () => {
    const rowEl = renderRow();
    expect(rowEl.className).toContain("overflow-x-auto");
    expect(rowEl.className).toContain("items-center");
    expect(rowEl.children.length).toBe(followups.length);
  });

  it("scrolls sideways with the wheel and stops preventing at the end", () => {
    const rowEl = renderRow();
    const first = fireEvent.wheel(rowEl, { deltaY: 40, deltaX: 0, deltaMode: 0, ctrlKey: false });
    // fireEvent returns false when the event was prevented.
    expect(first).toBe(false);
    expect(rowEl.scrollLeft).toBe(40);

    rowEl.scrollLeft = 200;
    const atEnd = fireEvent.wheel(rowEl, { deltaY: 40, deltaX: 0, deltaMode: 0, ctrlKey: false });
    expect(atEnd).toBe(true);
    expect(rowEl.scrollLeft).toBe(200);
  });
});
