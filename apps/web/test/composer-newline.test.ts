import type { KeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSendKey } from "@/components/composer/composer-box";
import { insertNewlineOnAltEnter } from "@/components/composer/composer-newline.fork";

const key = (init: { key?: string; shiftKey?: boolean; altKey?: boolean; composing?: boolean }) => {
  const preventDefault = vi.fn();
  return {
    event: {
      key: init.key ?? "Enter",
      shiftKey: init.shiftKey ?? false,
      altKey: init.altKey ?? false,
      nativeEvent: { isComposing: init.composing ?? false },
      preventDefault,
    } as unknown as KeyboardEvent<HTMLTextAreaElement>,
    preventDefault,
  };
};

describe("composer keys", () => {
  const exec = vi.fn(() => true);
  const original = document.execCommand;
  afterEach(() => {
    document.execCommand = original;
    exec.mockClear();
  });

  const stubExec = () => {
    document.execCommand = exec as typeof document.execCommand;
  };

  it("sends on Enter alone", () => {
    expect(isSendKey(key({}).event)).toBe(true);
  });

  it("keeps typing on Shift+Enter and Alt+Enter", () => {
    expect(isSendKey(key({ shiftKey: true }).event)).toBe(false);
    expect(isSendKey(key({ altKey: true }).event)).toBe(false);
  });

  it("inserts a newline on Alt+Enter, through the textarea's input event", () => {
    stubExec();
    const { event, preventDefault } = key({ altKey: true });
    insertNewlineOnAltEnter(event);
    expect(preventDefault).toHaveBeenCalled();
    expect(exec).toHaveBeenCalledWith("insertText", false, "\n");
  });

  it("leaves plain Enter and Shift+Enter to the browser and the send handler", () => {
    stubExec();
    for (const init of [{}, { shiftKey: true }]) {
      const { event, preventDefault } = key(init);
      insertNewlineOnAltEnter(event);
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(exec).not.toHaveBeenCalled();
  });

  it("never intercepts Enter during IME composition", () => {
    stubExec();
    for (const init of [{ composing: true }, { altKey: true, composing: true }]) {
      const { event, preventDefault } = key(init);
      expect(isSendKey(event)).toBe(false);
      insertNewlineOnAltEnter(event);
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(exec).not.toHaveBeenCalled();
  });
});
