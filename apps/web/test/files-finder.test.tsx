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

  it("shows the tree while the query is empty and filters by path while typing", async () => {
    const { client } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);

    // Wait for the file list to load and the tree to show.
    await screen.findByText("shortcuts.ts");
    expect(finder()).toBeTruthy();

    fireEvent.change(finder(), { target: { value: "src/lib" } });
    // The files under src/lib match; README.md doesn't.
    await waitForMatch("apps/web/src/lib/utils.ts");
    expect(screen.queryByText("README.md")).toBeNull();

    // The matching part of the path is highlighted.
    const mark = document.querySelector("mark");
    expect(mark?.textContent).toBe("src/lib");
  });

  it("moves the highlight with the arrow keys and opens the highlighted file on Enter", async () => {
    const { client, readFile } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);

    await screen.findByText("shortcuts.ts");
    fireEvent.change(finder(), { target: { value: "src/lib" } });
    await waitForMatch("apps/web/src/lib/utils.ts");

    fireEvent.keyDown(finder(), { key: "ArrowDown" });
    fireEvent.keyDown(finder(), { key: "Enter" });

    await waitFor(() => {
      expect(readFile).toHaveBeenCalledWith("s1", "apps/web/src/lib/shortcuts.ts");
    });
    await waitFor(() => {
      expect(fileViewProps.length).toBeGreaterThan(0);
    });
  });

  it("clears the query and returns to the tree on Escape", async () => {
    const { client } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);

    await screen.findByText("shortcuts.ts");
    fireEvent.change(finder(), { target: { value: "src/lib" } });
    await waitForMatch("apps/web/src/lib/utils.ts");

    fireEvent.keyDown(finder(), { key: "Escape" });
    expect(finder().value).toBe("");
    expect(await screen.findByText("README.md")).toBeTruthy();
  });

  it("focuses the finder when the Find file shortcut asks for it", async () => {
    const { client } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);
    await screen.findByText("shortcuts.ts");

    useUiStore.getState().requestFindFile();
    const input = finder();
    await waitFor(() => {
      expect(document.activeElement).toBe(input);
    });
  });
});
