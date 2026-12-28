import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ShortcutList } from "@/components/shell/shortcuts";
import { SHORTCUTS, shortcut } from "@/lib/shortcuts";

describe("Find file shortcut", () => {
  it('is registered as mod+p, label "Find file", group Panels', () => {
    expect(shortcut("findFile")).toEqual({
      id: "findFile",
      combo: "mod+p",
      label: "Find file",
      group: "Panels",
    });
    expect(SHORTCUTS.some((s) => s.id === "findFile")).toBe(true);
  });

  it("is listed in the shortcuts dialog list", () => {
    render(<ShortcutList />);
    expect(screen.getByText("Find file")).toBeTruthy();
  });
});
