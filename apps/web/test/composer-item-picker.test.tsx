import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "@/components/composer/composer";
import { createMockClient } from "@/lib/api/mock";
import { getDraft, useComposerStore } from "@/stores/composer";
import { renderWithClient } from "./utils";

const DRAFT = "item-picker";

function renderComposer(onSend = vi.fn()) {
  const client = createMockClient();
  const result = renderWithClient(
    <Composer
      draftKey={DRAFT}
      source={{ kind: "project", projectId: "p-storefront", provider: null }}
      placeholder="Message"
      options={null}
      sending={false}
      onSend={onSend}
    />,
    client,
  );
  return { ...result, onSend };
}

function box() {
  return screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
}

beforeEach(() => {
  localStorage.clear();
  useComposerStore.setState({ drafts: {}, options: {} });
});

describe("the # issue and PR picker", () => {
  it("lists matching items and inserts an editable issue reference without sending", async () => {
    const { onSend } = renderComposer();
    fireEvent.change(box(), { target: { value: "#14" } });

    const option = await screen.findByRole("option", { name: /#142/ });
    expect(option.getAttribute("aria-label")).toContain("Checkout e2e test is flaky on CI");
    fireEvent.keyDown(box(), { key: "Enter" });

    await waitFor(() => {
      const text = getDraft(useComposerStore.getState(), DRAFT).text;
      expect(text).toContain("Referenced issue #142: Checkout e2e test is flaky on CI");
    });
    const text = getDraft(useComposerStore.getState(), DRAFT).text;
    expect(text).toContain("State: open");
    expect(text).toContain("Link: https://github.com/hearth-co/storefront/issues/142");
    expect(text).toContain("Debt found while stabilising checkout:");
    expect(text).toContain("--- End referenced issue ---");
    expect(box().value).toBe(text);
    await waitFor(() => expect(box().selectionStart).toBe(text.length));
    expect(onSend).not.toHaveBeenCalled();
  });

  it("inserts a pull request reference", async () => {
    renderComposer();
    fireEvent.change(box(), { target: { value: "#58" } });
    const option = await screen.findByRole("option", { name: /#58/ });
    fireEvent.mouseDown(option);

    await waitFor(() => {
      const text = getDraft(useComposerStore.getState(), DRAFT).text;
      expect(text).toContain(
        "Referenced pull request #58: Accessibility fixes on the product page",
      );
    });
    const text = getDraft(useComposerStore.getState(), DRAFT).text;
    expect(text).toContain("State: open");
    expect(text).toContain("Link: https://github.com/hearth-co/storefront/pull/58");
    expect(text).not.toContain("Body:");
  });

  it("does not open for a # inside a word", async () => {
    renderComposer();
    fireEvent.change(box(), { target: { value: "C#" } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole("option")).toBeNull();
  });
});
