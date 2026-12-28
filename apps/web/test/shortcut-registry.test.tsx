import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ShortcutList, useGlobalShortcuts } from "@/components/shell/shortcuts";
import { FilesFinderButton } from "@/components/workbench/files-finder-button";
import { SHORTCUTS, shortcut } from "@/lib/shortcuts";
import { useLayoutStore } from "@/stores/layout";
import { useUiStore } from "@/stores/ui";
import { renderWithClient } from "./utils";

function GlobalShortcutProbe() {
  useGlobalShortcuts();
  return <input aria-label="Composer" />;
}

describe("Find file shortcut", () => {
  beforeEach(() => {
    useUiStore.setState({ findFileToken: 0, handledFindFileToken: 0 });
    useLayoutStore.setState({ rightTab: "diff", rightOpen: false });
  });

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

  it("opens the Files tab and requests finder focus from the global shortcut", async () => {
    renderWithClient(<GlobalShortcutProbe />, undefined, { withRouter: true });
    await screen.findByRole("textbox", { name: "Composer" });
    fireEvent.keyDown(window, { key: "p", code: "KeyP", ctrlKey: true });
    expect(useLayoutStore.getState().rightTab).toBe("files");
    expect(useLayoutStore.getState().rightOpen).toBe(true);
    await waitFor(() => expect(useUiStore.getState().findFileToken).toBeGreaterThan(0));
  });

  it("does not intercept Ctrl+P in another text field", async () => {
    renderWithClient(<GlobalShortcutProbe />, undefined, { withRouter: true });
    const composer = await screen.findByRole("textbox", { name: "Composer" });
    const event = new KeyboardEvent("keydown", {
      key: "p",
      code: "KeyP",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    composer.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(useUiStore.getState().findFileToken).toBe(0);
  });

  it("the Find file button opens Files and requests focus", () => {
    render(<FilesFinderButton />);
    fireEvent.click(screen.getByRole("button", { name: "Find file" }));
    expect(useLayoutStore.getState().rightTab).toBe("files");
    expect(useLayoutStore.getState().rightOpen).toBe(true);
    expect(useUiStore.getState().findFileToken).toBeGreaterThan(0);
  });
});
