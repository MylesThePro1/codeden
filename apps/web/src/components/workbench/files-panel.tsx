import { File as FileView } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, File, Files, Folder, FolderOpen, Search } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/common/bits";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import type { FileNode } from "@/lib/api/types";
import { DIFF_SURFACE_CSS } from "@/lib/diff-theme";
import { fileMatchRanges, rankFiles } from "@/lib/file-ranking";
import { buildFileTree } from "@/lib/file-tree";
import { useDiffThemes } from "@/lib/theme/diff-theme";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/stores/theme";
import { useUiStore } from "@/stores/ui";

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

/** The session folder's file tree (worktree or in place) plus a highlighted viewer (§12.3). */
export function FilesPanel({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const theme = useResolvedTheme();
  const syntax = useDiffThemes();
  const [selected, setSelected] = useState<string | null>(null);
  // The finder's query: empty shows the tree as before.
  const [query, setQuery] = useState("");
  // Keyboard highlight among the finder's matches.
  const [highlight, setHighlight] = useState(0);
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
      if (target) setSelected(target.path);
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
                  onClick={() => setSelected(m.path)}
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
            <TreeNode key={n.path} node={n} depth={0} selected={selected} onSelect={setSelected} />
          ))
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        {!selected ? (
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
