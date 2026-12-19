import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerBox } from "@/components/composer/composer-box";
import { useComposerStore } from "@/stores/composer";
import { renderWithClient } from "./utils";

/** Answer the pointer media query like a phone (coarse) or a desktop (fine) does. */
function setPointer(coarse: boolean) {
  const original = window.matchMedia;
  window.matchMedia = (query: string) =>
    ({
      matches: query === "(pointer: coarse)" ? coarse : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
  return () => {
    window.matchMedia = original;
  };
}

function renderComposer(draftKey: string) {
  return renderWithClient(
    <ComposerBox draftKey={draftKey} placeholder="Message" onKeyDown={() => {}}>
      <button type="button">Send</button>
    </ComposerBox>,
  );
}

/** The hidden file inputs, the Photos one (image-only) first. */
function fileInputs(container: HTMLElement) {
  const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="file"]'));
  const photos = inputs.find((i) => i.getAttribute("accept") === "image/*");
  const files = inputs.find((i) => i !== photos);
  if (!photos || !files) throw new Error("expected an image input and an any-type input");
  return { photos, files };
}

describe("ComposerBox attach on a touch screen", () => {
  let restorePointer = () => {};

  beforeEach(() => {
    useComposerStore.setState({ drafts: {}, options: {} });
    // jsdom has no object URLs for the composer's local image thumbnails.
    URL.createObjectURL = vi.fn(() => "blob:preview");
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    restorePointer();
    vi.restoreAllMocks();
  });

  it("offers Photos (image-only, multiple, no capture) and Files", async () => {
    restorePointer = setPointer(true);
    const { container } = renderComposer("attach-touch");
    const { photos, files } = fileInputs(container);
    expect(photos.multiple).toBe(true);
    expect(photos.hasAttribute("capture")).toBe(false);
    expect(files.multiple).toBe(true);
    expect(files.hasAttribute("accept")).toBe(false);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Attach files" }), { button: 0 });
    expect(await screen.findByRole("menuitem", { name: "Photos" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Files" })).toBeTruthy();
  });

  it("opens the image input from Photos and the any-type input from Files", async () => {
    restorePointer = setPointer(true);
    const { container } = renderComposer("attach-touch-targets");
    const { photos, files } = fileInputs(container);
    const opened: HTMLInputElement[] = [];
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
      this: HTMLInputElement,
    ) {
      opened.push(this);
    });

    fireEvent.pointerDown(screen.getByRole("button", { name: "Attach files" }), { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Photos" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Attach files" }), { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Files" }));

    expect(opened).toEqual([photos, files]);
  });

  it("keeps the direct file dialog with a mouse", () => {
    restorePointer = setPointer(false);
    const { container } = renderComposer("attach-desktop");
    const { files } = fileInputs(container);
    const opened: HTMLInputElement[] = [];
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
      this: HTMLInputElement,
    ) {
      opened.push(this);
    });

    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));

    expect(opened).toEqual([files]);
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("attaches an image picked from Photos", async () => {
    restorePointer = setPointer(true);
    const { container } = renderComposer("attach-touch-pick");
    const { photos } = fileInputs(container);
    const photo = new File([new Uint8Array([137, 80, 78, 71])], "pixel.png", {
      type: "image/png",
    });

    fireEvent.change(photos, { target: { files: [photo] } });

    await waitFor(() => {
      const [attachment] =
        useComposerStore.getState().drafts["attach-touch-pick"]?.attachments ?? [];
      expect(attachment?.type).toBe("image");
      expect(attachment?.name).toBe("pixel.png");
    });
  });
});
