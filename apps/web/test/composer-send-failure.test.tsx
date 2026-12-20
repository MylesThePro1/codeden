import type { Session, UserInputInit } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionComposer } from "@/components/composer/composer";
import type { SendMode } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { sessions } from "@/lib/api/mock/fixtures/sessions";
import { getDraft, useComposerStore } from "@/stores/composer";
import { renderWithClient } from "./utils";

const checkout = sessions.find((s) => s.id === "s-checkout");
if (!checkout) throw new Error("expected the checkout session fixture");
const SESSION: Session = checkout;

type Send = (sessionId: string, input: UserInputInit, mode: SendMode) => Promise<void>;

function composerWith(sendMessage: Send) {
  return renderWithClient(<SessionComposer session={SESSION} running={false} />, {
    ...createMockClient(),
    sendMessage,
  });
}

function attachImage(container: HTMLElement) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"][accept="image/*"]');
  if (!input) throw new Error("expected the composer's image input");
  const file = new File([new Uint8Array([137, 80, 78, 71])], "pixel.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  localStorage.clear();
  useComposerStore.setState({ drafts: {}, options: {} });
  // jsdom has no object URLs for the composer's local image thumbnails.
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});

describe("sending from the session composer", () => {
  it("keeps the text and the attachments, previews included, when the send fails", async () => {
    const sendMessage = vi.fn<Send>(async () => {
      throw new Error("Runner offline");
    });
    const { container } = composerWith(sendMessage);
    const box = screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Fix the flaky test" } });
    attachImage(container);
    await screen.findByRole("img", { name: "pixel.png" });

    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(getDraft(useComposerStore.getState(), SESSION.id).attachments).toHaveLength(1),
    );
    expect(getDraft(useComposerStore.getState(), SESSION.id).text).toBe("Fix the flaky test");
    expect(box.value).toBe("Fix the flaky test");
    expect(screen.getByRole("img", { name: "pixel.png" })).toBeTruthy();
    // The preview is still the draft's: nothing revoked it while the send could fail.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it("clears the draft and lets go of its previews once the send succeeds", async () => {
    const sendMessage = vi.fn<Send>(async () => {});
    const { container } = composerWith(sendMessage);
    const box = screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Fix the flaky test" } });
    attachImage(container);
    await screen.findByRole("img", { name: "pixel.png" });

    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview"));
    expect(getDraft(useComposerStore.getState(), SESSION.id)).toEqual({
      text: "",
      attachments: [],
    });
  });
});
