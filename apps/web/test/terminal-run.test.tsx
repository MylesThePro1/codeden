import { fireEvent, screen, waitFor } from "@testing-library/react";
import { StreamdownContext, type StreamdownContextType } from "streamdown";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShellCodeBlock } from "@/components/thread/shell-code-block";
import { createMockClient } from "@/lib/api/mock";
import {
  onTerminalRun,
  resetTerminalRun,
  shellCommand,
  TerminalRunContext,
} from "@/lib/terminal-run";
import { useLayoutStore } from "@/stores/layout";
import { renderWithClient } from "./utils";

describe("shellCommand", () => {
  it("runs shell blocks and plain blocks, but not other languages", () => {
    expect(shellCommand("bash", "pnpm test\n")).toBe("pnpm test");
    expect(shellCommand("zsh", "ls")).toBe("ls");
    expect(shellCommand("", "pnpm test")).toBe("pnpm test");
    expect(shellCommand("ts", "pnpm test")).toBeNull();
    expect(shellCommand("text", "pnpm test")).toBeNull();
    expect(shellCommand("sh", "  \n")).toBeNull();
  });

  it("sends a multi-line block as it is", () => {
    expect(shellCommand("sh", "cd app\r\npnpm i\n\n")).toBe("cd app\npnpm i");
  });

  it("keeps only prompted lines of a session, without the prompt", () => {
    expect(shellCommand("console", "$ npm i\nadded 3 packages\n$ npm test\nok")).toBe(
      "npm i\nnpm test",
    );
    expect(shellCommand("bash", "  $ git status")).toBe("git status");
    expect(shellCommand("terminal", "echo $HOME")).toBe("echo $HOME");
  });
});

const context = {
  codeBlockMaxHeight: 400,
  controls: true,
  isAnimating: false,
  lineNumbers: true,
  mode: "static",
  shikiTheme: ["github-light-default", "github-dark-default"],
  tableMaxHeight: 300,
} as StreamdownContextType;

function renderBlock(code: string, language = "sh") {
  const client = createMockClient();
  const check = vi.fn();
  client.checkTerminalRun = check;
  renderWithClient(
    <TerminalRunContext.Provider value={{ sessionId: "s-pm-storefront" }}>
      <StreamdownContext.Provider value={context}>
        <ShellCodeBlock code={code} language={language} isIncomplete={false} />
      </StreamdownContext.Provider>
    </TerminalRunContext.Provider>,
    client,
  );
  return check;
}

describe("Run in terminal", () => {
  afterEach(() => {
    resetTerminalRun();
    useLayoutStore.setState({ drawerOpen: false });
  });

  it("routes the command through the session policy before running it", async () => {
    const check = renderBlock("pnpm test");
    check.mockResolvedValue({
      decision: "ask",
      reason: "Writes outside the worktree",
    });
    const ran = vi.fn();
    onTerminalRun(ran);

    fireEvent.click(screen.getByLabelText("Run in terminal"));

    expect(check).toHaveBeenCalledWith("s-pm-storefront", "pnpm test");
    expect(await screen.findByText(/Writes outside the worktree/)).toBeTruthy();
    expect(ran).not.toHaveBeenCalled();
    // The drawer opens only once the person confirms.
    expect(useLayoutStore.getState().drawerOpen).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(ran).toHaveBeenCalledWith("pnpm test");
  });

  it("refuses a write in a read-only session without running it", async () => {
    const check = renderBlock("rm -rf build");
    check.mockResolvedValue({
      decision: "deny",
      reason: "Writing files is not allowed in a read-only session",
    });
    const ran = vi.fn();
    onTerminalRun(ran);

    fireEvent.click(screen.getByLabelText("Run in terminal"));

    expect(await screen.findByText(/not allowed in a read-only session/)).toBeTruthy();
    expect(ran).not.toHaveBeenCalled();
    expect(useLayoutStore.getState().drawerOpen).toBe(false);
  });

  it("runs an allowed single-line command straight away", async () => {
    const check = renderBlock("ls");
    check.mockResolvedValue({ decision: "allow" });
    const ran = vi.fn();
    onTerminalRun(ran);

    fireEvent.click(screen.getByLabelText("Run in terminal"));

    expect(check).toHaveBeenCalledWith("s-pm-storefront", "ls");
    await waitFor(() => expect(ran).toHaveBeenCalledWith("ls"));
  });

  it("offers Run on a plain block", () => {
    renderBlock("echo hi", "");
    expect(screen.getByLabelText("Run in terminal")).toBeTruthy();
  });

  it("offers no Run on a text block", () => {
    renderBlock("echo hi", "text");
    expect(screen.queryByLabelText("Run in terminal")).toBeNull();
  });
});
