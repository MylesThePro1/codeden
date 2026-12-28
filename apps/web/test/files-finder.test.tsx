import type { SessionFileList } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FilesPanel } from "@/components/workbench/files-panel";
import { createMockClient } from "@/lib/api/mock";
import { useUiStore } from "@/stores/ui";
import { renderWithClient } from "./utils";

// The file viewer is heavy for jsdom; record its props instead of rendering it.
const fileViewProps = vi.hoisted(() => [] as unknown[]);

vi.mock("@pierre/diffs/react", () => ({
  File: (props: unknown) => {
    fileViewProps.push(props);
    return null;
  },
}));

const fileEntries = [
  { path: "apps/web/src/lib/shortcuts.ts", kind: "file" as const },
  { path: "apps/web/src/lib/utils.ts", kind: "file" as const },
  { path: "README.md", kind: "file" as const },
];

/** A mock client whose file list and file contents are the test's. */
function stubClient() {
  const client = createMockClient();
  const list = {
    root: "/wt",
    entries: fileEntries,
    truncated: false,
  } satisfies SessionFileList;
  vi.spyOn(client, "listFiles").mockResolvedValue(list);
  vi.spyOn(client, "readFile").mockImplementation((_id: string, path: string) =>
    Promise.resolve({
      path,
      content: `// ${path}\n`,
      sizeBytes: path.length,
      binary: false,
      truncated: false,
    }),
  );
  return { client, readFile: vi.mocked(client.readFile) };
}

function finder() {
  return screen.getByPlaceholderText<HTMLInputElement>("Find a file");
}

/** Wait until a result row for `path` appears. */
async function waitForMatch(path: string) {
  await waitFor(() => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes(path),
    );
    if (!btn) throw new Error(`no match row for ${path}`);
  });
}

describe("FilesPanel finder", () => {
  beforeEach(() => {
    fileViewProps.length = 0;
  });

  it("shows the tree while empty, then filters and highlights matching path characters", async () => {
    const { client } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);

    await screen.findByText("shortcuts.ts");
    expect(finder().getAttribute("role")).toBe("combobox");

    fireEvent.change(finder(), { target: { value: "sl" } });
    await waitForMatch("apps/web/src/lib/shortcuts.ts");
    await waitForMatch("apps/web/src/lib/utils.ts");
    expect(screen.queryByText("README.md")).toBeNull();

    const row = Array.from(document.querySelectorAll('[role="option"]')).find((option) =>
      option.textContent?.includes("apps/web/src/lib/shortcuts.ts"),
    );
    expect(Array.from(row?.querySelectorAll("mark") ?? []).map((mark) => mark.textContent)).toEqual(
      ["s", "l"],
    );
    const options = screen.getAllByRole("option");
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    expect(options[1]?.getAttribute("aria-selected")).toBe("false");
  });

  it("moves the active option with arrows and opens it in the file viewer on Enter", async () => {
    const { client, readFile } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);

    await screen.findByText("shortcuts.ts");
    fireEvent.change(finder(), { target: { value: "src/lib" } });
    await waitForMatch("apps/web/src/lib/utils.ts");

    fireEvent.keyDown(finder(), { key: "ArrowDown" });
    const activeId = finder().getAttribute("aria-activedescendant");
    expect(document.getElementById(activeId ?? "")?.textContent).toContain("shortcuts.ts");
    fireEvent.keyDown(finder(), { key: "Enter" });

    await waitFor(() => {
      expect(readFile).toHaveBeenCalledWith("s1", "apps/web/src/lib/shortcuts.ts");
    });
    await waitFor(() => {
      expect(fileViewProps.length).toBeGreaterThan(0);
    });
  });

  it("shows the capped-results hint and clears the query to restore the tree on Escape", async () => {
    const { client } = stubClient();
    const manyEntries = [
      ...Array.from({ length: 22 }, (_, i) => ({
        path: `src/lib/file${i}.ts`,
        kind: "file" as const,
      })),
      { path: "README.md", kind: "file" as const },
    ];
    vi.mocked(client.listFiles).mockResolvedValue({
      root: "/wt",
      entries: manyEntries,
      truncated: false,
    });
    renderWithClient(<FilesPanel sessionId="s1" />, client);

    await screen.findByText("file0.ts");
    fireEvent.change(finder(), { target: { value: "src/lib" } });
    await screen.findByRole("status");
    expect(screen.getByRole("status").textContent).toBe("More matches");

    fireEvent.keyDown(finder(), { key: "Escape" });
    expect(finder().value).toBe("");
    expect(await screen.findByText("README.md")).toBeTruthy();
  });

  it("focuses only for a new Find file request", async () => {
    const { client } = stubClient();
    const first = renderWithClient(<FilesPanel sessionId="s1" />, client);
    await screen.findByText("shortcuts.ts");

    useUiStore.getState().requestFindFile();
    const input = finder();
    await waitFor(() => {
      expect(document.activeElement).toBe(input);
    });
    expect(useUiStore.getState().handledFindFileToken).toBe(useUiStore.getState().findFileToken);

    first.unmount();
    renderWithClient(<FilesPanel sessionId="s1" />, client);
    await screen.findByText("shortcuts.ts");
    expect(document.activeElement).not.toBe(finder());

    useUiStore.getState().requestFindFile();
    await waitFor(() => expect(document.activeElement).toBe(finder()));
  });
});
