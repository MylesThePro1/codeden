import { File as FileView } from "@pierre/diffs/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  Crosshair,
  File,
  Files,
  Folder,
  FolderOpen,
  Pencil,
  RotateCcw,
  Save,
  Search,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/bits";
import { OutdatedNote } from "@/components/common/unsaved";
import { CodeEditor } from "@/components/on-demand";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import type { FileNode } from "@/lib/api/types";
import { DIFF_SURFACE_CSS } from "@/lib/diff-theme";
import { fileMatchRanges, rankFiles } from "@/lib/file-ranking";
import { buildFileTree } from "@/lib/file-tree";
import { useTranscript } from "@/lib/queries";
import { useDiffThemes } from "@/lib/theme/diff-theme";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/stores/theme";
import { useUiStore } from "@/stores/ui";
import { useUnsaved } from "@/stores/unsaved";

const statusColor = {
  added: "text-diff-add",
  modified: "text-status-waiting",
  deleted: "text-diff-del",
};

function TreeNode({
  node,
  depth,
  selected,
  onSelect,
}: {
  node: FileNode;
  depth: number;
  selected: string | null;
  onSelect: (p: string) => void;
}) {
  const [open, setOpen] = useState(depth < 1 && (node.children?.length ?? 0) < 40);
  const isDir = node.kind === "dir";
  // Reveal the selected file: open the folders on the way to it (e.g. while following the agent).
  const holdsSelected = isDir && Boolean(selected?.startsWith(`${node.path}/`));
  useEffect(() => {
    if (holdsSelected) setOpen(true);
  }, [holdsSelected]);
  return (
    <>
      <button
        type="button"
        onClick={() => (isDir ? setOpen((v) => !v) : onSelect(node.path))}
        style={{ paddingLeft: 8 + depth * 14 }}
        className={cn(
          "flex h-[26px] w-full items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] text-foreground/85 hover:bg-accent/60",
          selected === node.path && "bg-accent text-foreground",
        )}
      >
        {isDir ? (
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
        ) : (
          <span className="w-3" />
        )}
        {isDir ? (
          open ? (
            <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          )
        ) : (
          <File className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className={cn("truncate", node.status && statusColor[node.status])}>{node.name}</span>
        {node.status && (
          <span className={cn("ml-auto font-mono text-3xs", statusColor[node.status])}>
            {node.status[0]?.toUpperCase()}
          </span>
        )}
      </button>
      {isDir &&
        open &&
        node.children?.map((c) => (
          <TreeNode
            key={c.path}
            node={c}
            depth={depth + 1}
            selected={selected}
            onSelect={onSelect}
          />
        ))}
    </>
  );
}

/** A path with the part the query matched highlighted. */
function HighlightedPath({ path, query }: { path: string; query: string }) {
  const ranges = fileMatchRanges(path, query);
  if (!ranges.length) return <>{path}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) parts.push(path.slice(cursor, range.start));
    parts.push(
      <mark key={range.start} className="rounded-[3px] bg-primary/15 px-px text-foreground">
        {path.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  }
  if (cursor < path.length) parts.push(path.slice(cursor));
  return <>{parts}</>;
}

/**
 * The session folder's file tree (worktree or in place) plus a viewer and an editor (§12.3):
 * a text file opens in the Edit mode, which saves it back through the guarded write path.
 * What isn't saved yet is kept per file (`useUnsaved`) while another file is open or the panel
 * is closed, and a file the agent changed under the edit says so before its draft overwrites it.
 */
export function FilesPanel({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const theme = useResolvedTheme();
  const syntax = useDiffThemes();
  const [selected, setSelected] = useState<string | null>(null);
  // The finder's query: empty shows the tree as before.
  const [query, setQuery] = useState("");
  // Keyboard highlight among the finder's matches.
  const [highlight, setHighlight] = useState(0);
  // "Follow the agent": open the file the agent most recently edited.
  const [follow, setFollow] = useState(
    () => localStorage.getItem(`files:follow:${sessionId}`) === "1",
  );
  useEffect(() => {
    localStorage.setItem(`files:follow:${sessionId}`, follow ? "1" : "0");
  }, [follow, sessionId]);
  const { transcript } = useTranscript(sessionId);
  const seenIdsRef = useRef<{ sessionId: string; ids: Set<string> } | null>(null);
  const finderRef = useRef<HTMLInputElement>(null);
  const resultRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // The Find file shortcut (Ctrl/Cmd+P) focuses the finder.
  const findFileToken = useUiStore((s) => s.findFileToken);
  const handledFindFileToken = useUiStore((s) => s.handledFindFileToken);
  const handleFindFileRequest = useUiStore((s) => s.handleFindFileRequest);
  useEffect(() => {
    if (findFileToken <= handledFindFileToken) return;
    finderRef.current?.focus();
    handleFindFileRequest(findFileToken);
  }, [findFileToken, handledFindFileToken, handleFindFileRequest]);
  const list = useQuery({
    queryKey: ["files", sessionId],
    queryFn: () => client.listFiles(sessionId),
  });
  const git = useQuery({
    queryKey: ["git-status", sessionId],
    queryFn: () => client.gitStatus(sessionId),
    retry: false,
  });
  const tree = useMemo(
    () => (list.data ? buildFileTree(list.data.entries, git.data?.files) : []),
    [list.data, git.data],
  );
  const file = useQuery({
    queryKey: ["file", sessionId, selected],
    queryFn: () => client.readFile(sessionId, selected ?? ""),
    enabled: Boolean(selected),
    retry: false,
  });
  // The Edit mode's draft: keyed per file, so what wasn't saved is kept while another file is
  // open or the panel is closed. CodeMirror keeps LF line endings; the saved base is in that form.
  const [editing, setEditing] = useState(false);
  const saved =
    file.data && file.data.path === selected ? file.data.content.replace(/\r\n/g, "\n") : "";
  const unsaved = useUnsaved(`session-file:${sessionId}:${selected ?? ""}`, saved);
  const draft = unsaved.value;
  const dirty = unsaved.dirty;
  // A binary file and a file whose read was cut off stay view-only.
  const canEdit = Boolean(file.data && !file.data.binary && !file.data.truncated);
  const saveFile = useMutation({
    mutationFn: (content: string) => {
      if (!selected) throw new Error("No file is open");
      return client.writeFile(sessionId, { path: selected, content });
    },
    onSuccess: (res, content) => {
      unsaved.drop();
      setEditing(false);
      queryClient.setQueryData(["file", sessionId, selected], (old: typeof file.data) =>
        old ? { ...old, content, sizeBytes: res.sizeBytes } : old,
      );
      void queryClient.invalidateQueries({ queryKey: ["file", sessionId, selected] });
      void queryClient.invalidateQueries({ queryKey: ["files", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["diff", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["git-status", sessionId] });
    },
    onError: (e) =>
      toast.error("Not saved", {
        description: e instanceof Error ? e.message : String(e),
      }),
  });
  const saveNow = () => {
    if (!dirty || saveFile.isPending || !selected) return;
    saveFile.mutate(draft);
  };
  const discard = () => {
    unsaved.drop();
    setEditing(false);
  };
  // Opening another file while something isn't saved asks first; the draft is kept either way.
  // Picking a file by hand stops following the agent.
  const selectFile = (path: string) => {
    setFollow(false);
    if (dirty) {
      const keep = window.confirm(
        `"${selected}" has unsaved changes. Open "${path}" anyway? Your draft is kept until you save or discard it.`,
      );
      if (!keep) return;
    }
    setEditing(false);
    setSelected(path);
  };
  // Save with Ctrl/Cmd+S even when the editor isn't focused; the editor's own keymap has
  // already handled it (and prevented the default) when it is.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s" || e.defaultPrevented) return;
      e.preventDefault();
      saveNow();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // Follow the agent: when a new file_edit tool call arrives and following is on, open its last
  // changed path. The initial load of a session records seen ids and does not jump.
  useEffect(() => {
    if (!transcript) return;
    const ids = Object.keys(transcript.items);
    if (seenIdsRef.current?.sessionId !== sessionId) {
      seenIdsRef.current = { sessionId, ids: new Set(ids) };
      return;
    }
    const seen = seenIdsRef.current.ids;
    let lastPath: string | null = null;
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const item = transcript.items[id]?.item;
      if (item?.kind === "tool_call" && item.toolKind === "file_edit") {
        const last = item.changes.at(-1);
        if (last) lastPath = last.path;
      }
    }
    if (follow && lastPath) {
      setEditing(false);
      setSelected(lastPath);
    }
  }, [transcript, follow, sessionId]);

  const fileList = list.data;
  const { matches, hasMore } = useMemo(
    () => (fileList ? rankFiles(fileList, query, 20) : { matches: [], hasMore: false }),
    [fileList, query],
  );
  const activeIndex = matches.length ? Math.min(highlight, matches.length - 1) : -1;
  const resultListId = `file-finder-results-${sessionId}`;
  const activeId = activeIndex >= 0 ? `${resultListId}-${activeIndex}` : undefined;
  useEffect(() => {
    if (activeIndex >= 0) resultRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  // Finder keys: Up/Down move the highlight, Enter opens the highlighted file, Esc clears
  // the query and returns to the tree.
  const onFinderKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!matches.length) return;
      e.preventDefault();
      setHighlight((h) => {
        const n = matches.length;
        return e.key === "ArrowDown" ? (h + 1) % n : (h - 1 + n) % n;
      });
      return;
    }
    if (e.key === "Enter") {
      if (!matches.length) return;
      e.preventDefault();
      const target = matches[Math.max(activeIndex, 0)];
      if (target) selectFile(target.path);
      return;
    }
    if (e.key === "Escape") {
      if (!query) return;
      e.preventDefault();
      setQuery("");
      return;
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-border p-1.5">
        <div className="flex items-center gap-1.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={finderRef}
            data-files-finder
            role="combobox"
            aria-autocomplete="list"
            aria-controls={query ? resultListId : undefined}
            aria-expanded={Boolean(query && matches.length)}
            aria-activedescendant={activeId}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={onFinderKeyDown}
            placeholder="Find a file"
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-transparent px-1.5 text-[12.5px] text-foreground outline-none focus:border-accent"
          />
        </div>
      </div>
      <div className="shrink-0 border-b border-border px-1.5 py-1">
        <button
          type="button"
          onClick={() => setFollow((v) => !v)}
          title="Open the file the agent most recently edited as the turn runs. Picking a file by hand turns this off."
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            follow && "bg-accent text-foreground",
          )}
        >
          <Crosshair className="size-3.5" />
          Follow the agent
        </button>
      </div>
      <div className="max-h-[42%] shrink-0 overflow-y-auto border-b border-border p-1.5 scroll-thin">
        {query ? (
          <>
            <div id={resultListId} role="listbox" aria-label="File matches">
              {matches.map((m, i) => (
                <button
                  key={m.path}
                  id={`${resultListId}-${i}`}
                  ref={(el) => {
                    resultRefs.current[i] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={i === activeIndex}
                  onClick={() => selectFile(m.path)}
                  className={cn(
                    "flex w-full items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] text-foreground/85 hover:bg-accent/60",
                    i === activeIndex && "bg-accent text-foreground",
                  )}
                >
                  <HighlightedPath path={m.path} query={query} />
                </button>
              ))}
            </div>
            {hasMore && (
              <div role="status" className="px-2 py-1 text-[11.5px] text-muted-foreground">
                More matches
              </div>
            )}
          </>
        ) : list.error ? (
          <div className="p-2 text-xs text-status-failed">{list.error.message}</div>
        ) : list.isLoading ? (
          <div className="space-y-1.5 p-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-4 w-3/4" />
            ))}
          </div>
        ) : (
          tree.map((n) => (
            <TreeNode key={n.path} node={n} depth={0} selected={selected} onSelect={selectFile} />
          ))
        )}
      </div>
      {selected && (
        <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-1.5">
          <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
            {selected}
          </code>
          {canEdit && !editing && (
            <Button size="xs" variant="ghost" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          )}
          {editing && (
            <>
              {dirty && (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-status-waiting"
                  title="Unsaved changes"
                />
              )}
              <Button size="xs" variant="ghost" disabled={!dirty} onClick={discard}>
                <RotateCcw /> Discard
              </Button>
              <Button size="xs" disabled={!dirty || saveFile.isPending} onClick={saveNow}>
                <Save /> Save
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setEditing(false)}>
                Done
              </Button>
            </>
          )}
        </div>
      )}
      {editing && unsaved.outdated && (
        <OutdatedNote what="This file" onDiscard={discard} className="shrink-0" />
      )}
      <div className={editing ? "min-h-0 flex-1" : "min-h-0 flex-1 overflow-auto scroll-thin"}>
        {editing && canEdit && file.data ? (
          <CodeEditor
            docKey={selected ?? ""}
            path={selected ?? ""}
            value={draft}
            onChange={unsaved.set}
            onSave={saveNow}
          />
        ) : editing && !canEdit ? null : !selected ? (
          <EmptyState icon={<Files />} title="Pick a file" className="h-full">
            Browse the session's folder.
          </EmptyState>
        ) : file.error ? (
          <EmptyState icon={<Files />} title="Can't show this file" className="h-full">
            {file.error.message}
          </EmptyState>
        ) : file.data?.binary ? (
          <EmptyState icon={<Files />} title="Binary file" className="h-full">
            {file.data.path} isn't shown as text.
          </EmptyState>
        ) : file.data ? (
          <FileView
            file={{ name: file.data.path, contents: file.data.content }}
            options={{
              theme: syntax,
              unsafeCSS: DIFF_SURFACE_CSS,
              themeType: theme,
              overflow: "scroll",
              stickyHeader: true,
            }}
          />
        ) : (
          <div className="space-y-2 p-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-3.5" style={{ width: `${50 + ((i * 17) % 45)}%` }} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
