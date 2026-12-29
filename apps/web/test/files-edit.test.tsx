import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FilesPanel } from "@/components/workbench/files-panel";
import { createMockClient } from "@/lib/api/mock";
import { forgetAllUnsaved } from "@/stores/unsaved";
import { renderWithClient } from "./utils";

// The viewer and the editor are heavy for jsdom; record their props instead of rendering them.
const fileViewProps = vi.hoisted(() => [] as Array<{ file: { name: string; contents: string } }>);
const editorProps = vi.hoisted(
  () =>
    [] as Array<{
      docKey: string;
      value: string;
      onChange: (value: string) => void;
      onSave?: () => void;
    }>,
);

vi.mock("@pierre/diffs/react", () => ({
  File: (props: { file: { name: string; contents: string } }) => {
    fileViewProps.push(props);
    return null;
  },
}));

vi.mock("@/components/on-demand", () => ({
  CodeEditor: (props: (typeof editorProps)[number]) => {
    editorProps.push(props);
    return null;
  },
}));

const files = ["notes.md", "todo.txt"];

/** A mock client whose files are `onDisk` until a save goes through. */
function stubClient() {
  const client = createMockClient();
  const onDisk: Record<string, string> = {
    "notes.md": "# Notes\n",
    "todo.txt": "- ship it\n",
  };
  vi.spyOn(client, "listFiles").mockResolvedValue({
    root: "/wt",
    entries: files.map((path) => ({ path, kind: "file" as const })),
    truncated: false,
  });
  vi.spyOn(client, "readFile").mockImplementation((_id: string, path: string) =>
    Promise.resolve({
      path,
      content: onDisk[path] ?? "",
      sizeBytes: (onDisk[path] ?? "").length,
      binary: false,
      truncated: false,
    }),
  );
  const writeFile = vi.spyOn(client, "writeFile").mockImplementation((_id: string, req) => {
    onDisk[req.path] = req.content;
    return Promise.resolve({ path: req.path, sizeBytes: req.content.length });
  });
  const gitStatus = vi
    .spyOn(client, "gitStatus")
    .mockResolvedValue({ branch: "main", baseBranch: null, ahead: 0, behind: 0, files: [] });
  return { client, writeFile, gitStatus, onDisk };
}

const editor = () => editorProps.at(-1) as (typeof editorProps)[number];
const view = () => fileViewProps.at(-1);

/** The draft has flushed: Save is enabled (dirty) and no longer pending. */
async function untilDirty() {
  await waitFor(() => {
    const save = screen.getByRole("button", { name: /Save/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });
}

beforeEach(() => {
  fileViewProps.length = 0;
  editorProps.length = 0;
  forgetAllUnsaved();
});

describe("FilesPanel Edit mode", () => {
  it("edits a text file, saves it and refreshes the queries", async () => {
    const { client, writeFile, gitStatus } = stubClient();
    const listFiles = vi.mocked(client.listFiles);
    renderWithClient(<FilesPanel sessionId="s1" />, client);

    fireEvent.click(await screen.findByText("notes.md"));
    await waitFor(() => expect(view()?.file.contents).toBe("# Notes\n"));

    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await waitFor(() => expect(editor()).toBeTruthy());
    expect(editor().value).toBe("# Notes\n");
    expect(editor().docKey).toBe("notes.md");

    editor().onChange("# Notes\nEdited.\n");
    await untilDirty();
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await waitFor(() => {
      expect(writeFile).toHaveBeenCalledWith("s1", {
        path: "notes.md",
        content: "# Notes\nEdited.\n",
      });
    });
    // The viewer shows the saved content once the queries refresh; the lists refetch too.
    await waitFor(() => expect(view()?.file.contents).toBe("# Notes\nEdited.\n"));
    await waitFor(() => expect(listFiles.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(gitStatus.mock.calls.length).toBeGreaterThan(1));
    // Back to the viewer: the Edit toggle is offered again.
    expect(await screen.findByRole("button", { name: /Edit/ })).toBeTruthy();
  });

  it("saves with Ctrl+S while the editor isn't focused", async () => {
    const { client, writeFile } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);
    fireEvent.click(await screen.findByText("notes.md"));
    await waitFor(() => expect(view()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await waitFor(() => expect(editor()).toBeTruthy());
    editor().onChange("# Notes\nTyped.\n");
    await untilDirty();

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => {
      expect(writeFile).toHaveBeenCalledWith("s1", {
        path: "notes.md",
        content: "# Notes\nTyped.\n",
      });
    });
  });

  it("discards the draft and shows the last saved content", async () => {
    const { client, writeFile } = stubClient();
    renderWithClient(<FilesPanel sessionId="s1" />, client);
    fireEvent.click(await screen.findByText("notes.md"));
    await waitFor(() => expect(view()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await waitFor(() => expect(editor()).toBeTruthy());
    editor().onChange("# Changed\n");
    await untilDirty();
    fireEvent.click(screen.getByRole("button", { name: /Discard/ }));

    expect(await screen.findByRole("button", { name: /Edit/ })).toBeTruthy();
    expect(view()?.file.contents).toBe("# Notes\n");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("asks before switching files while dirty, and keeps the draft either way", async () => {
    const { client } = stubClient();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderWithClient(<FilesPanel sessionId="s1" />, client);
    fireEvent.click(await screen.findByText("notes.md"));
    await waitFor(() => expect(view()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await waitFor(() => expect(editor()).toBeTruthy());
    editor().onChange("# Draft\n");
    await untilDirty();

    // Declining keeps the current file and its draft.
    fireEvent.click(screen.getByText("todo.txt"));
    expect(confirm).toHaveBeenCalled();
    expect(editor().value).toBe("# Draft\n");

    // Accepting switches; coming back restores the kept draft.
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByText("todo.txt"));
    await waitFor(() => expect(view()?.file.name).toBe("todo.txt"));
    fireEvent.click(screen.getByText("notes.md"));
    await waitFor(() => expect(view()?.file.contents).toBe("# Notes\n"));
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await waitFor(() => expect(editor().value).toBe("# Draft\n"));
    confirm.mockRestore();
  });

  it("stays view-only for a binary file and a truncated file", async () => {
    const { client } = stubClient();
    vi.mocked(client.readFile).mockImplementation((_id: string, path: string) =>
      Promise.resolve({
        path,
        content: "",
        sizeBytes: path === "notes.md" ? 8 : 1024 * 1024 + 1,
        binary: path === "notes.md",
        truncated: path !== "notes.md",
      }),
    );
    renderWithClient(<FilesPanel sessionId="s1" />, client);
    fireEvent.click(await screen.findByText("notes.md"));
    await screen.findByText("Binary file");
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();

    fireEvent.click(screen.getByText("todo.txt"));
    await waitFor(() => expect(view()?.file.name).toBe("todo.txt"));
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();
  });
});
