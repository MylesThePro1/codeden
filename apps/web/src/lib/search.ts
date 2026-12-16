import {
  cleanSearchQuery,
  type Role,
  SAVED_TRANSCRIPT_SEARCH_MAX,
  type SavedTranscriptSearch,
  type Session,
  type Settings,
  type Snapshot,
  type ToolKind,
  TRANSCRIPT_SEARCH_MIN_TERM,
  type TranscriptSearchHit,
  type TranscriptSearchKind,
} from "@codeden/contracts";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useClient } from "./api";
import { snapshotKey, useSnapshotData } from "./queries";

/** True when the query has a term long enough to search transcripts with (3+ characters). */
export function canSearchTranscripts(q: string): boolean {
  return q
    .trim()
    .split(/\s+/)
    .some((t) => [...t].length >= TRANSCRIPT_SEARCH_MIN_TERM);
}

/** `value`, once it has stopped changing for `ms`. */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (ms <= 0) {
      setSettled(value);
      return;
    }
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return ms <= 0 ? value : settled;
}

/** Which sessions and items a transcript search looks in. */
export interface TranscriptSearchFilters {
  projectId?: string;
  /** Only this session (the in-session prompt jump). */
  sessionId?: string;
  role?: Role;
  /** Only items of these kinds. */
  kinds?: TranscriptSearchKind[];
  /** Only tool calls of these kinds (implies tool calls). */
  toolKinds?: ToolKind[];
  /** Only items created at or after this ISO timestamp. */
  from?: string;
  /** Only items created at or before this ISO timestamp. */
  to?: string;
  /** False leaves out archived sessions (they are included by default). */
  includeArchived?: boolean;
}

/** The prompt (`user_message`) hits in `hits`, newest first: what the prompt jump offers. */
export function promptHits<T extends Pick<TranscriptSearchHit, "kind">>(
  hits: readonly T[] | undefined,
): T[] {
  return (hits ?? []).filter((h) => h.kind === "user_message");
}

/**
 * Search transcripts as the user types (§13), one page of the newest matches: waits
 * `debounceMs` after the last keystroke, keeps the previous hits on screen while the next
 * search runs, and does nothing until the query has a term of 3+ characters.
 */
export function useTranscriptSearch(
  q: string,
  opts: TranscriptSearchFilters & { limit?: number; debounceMs?: number } = {},
) {
  const client = useClient();
  const settled = useDebouncedValue(q.trim(), opts.debounceMs ?? 200);
  const enabled = canSearchTranscripts(settled);
  const { limit, projectId, sessionId, role, kinds, toolKinds, from, to, includeArchived } = opts;
  const query = useQuery({
    queryKey: [
      "search",
      "transcripts",
      settled,
      limit,
      projectId,
      sessionId,
      role,
      kinds?.join(","),
      toolKinds?.join(","),
      from,
      to,
      includeArchived,
    ],
    queryFn: () =>
      client.searchTranscripts({
        q: settled,
        limit,
        projectId,
        sessionId,
        role,
        kinds,
        toolKinds,
        from,
        to,
        includeArchived,
      }),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  return {
    data: enabled ? query.data : undefined,
    error: query.error,
    /** Typing hasn't settled, or a search is running. */
    searching: canSearchTranscripts(q) && (q.trim() !== settled || query.isFetching),
  };
}

/**
 * Every match for `q`, newest first, a page at a time (the results page): `loadMore` fetches
 * the next page while `hasMore`.
 */
export function useTranscriptSearchPages(
  q: string,
  opts: TranscriptSearchFilters & { limit: number },
) {
  const client = useClient();
  const settled = q.trim();
  const enabled = canSearchTranscripts(settled);
  const { limit, projectId, sessionId, role, kinds, toolKinds, from, to, includeArchived } = opts;
  const query = useInfiniteQuery({
    queryKey: [
      "search",
      "transcripts",
      "pages",
      settled,
      limit,
      projectId,
      sessionId,
      role,
      kinds?.join(","),
      toolKinds?.join(","),
      from,
      to,
      includeArchived,
    ],
    queryFn: ({ pageParam }) =>
      client.searchTranscripts({
        q: settled,
        limit,
        projectId,
        sessionId,
        role,
        kinds,
        toolKinds,
        from,
        to,
        includeArchived,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const pages = enabled ? query.data?.pages : undefined;
  return {
    /** Undefined until the first page arrives. */
    hits: pages?.flatMap((p) => p.hits),
    query: pages?.[0]?.query ?? settled,
    error: query.error,
    searching: query.isFetching && !query.isFetchingNextPage,
    hasMore: Boolean(query.hasNextPage),
    loadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
  };
}

/**
 * Where a hit opens in its session (§13): `item` is the root-thread item to scroll to. For an
 * item inside a subagent's thread that is the subagent card, and `thread` and `threadItem` open
 * that thread beside it at the item itself.
 */
export function hitLinkSearch(
  hit: Pick<TranscriptSearchHit, "itemId" | "threadId" | "anchorItemId">,
): { item: string; thread?: string; threadItem?: string } {
  if (hit.anchorItemId === hit.itemId) return { item: hit.itemId };
  return { item: hit.anchorItemId, thread: hit.threadId, threadItem: hit.itemId };
}

/** What kind of transcript entry matched, in a word. */
export function hitKindLabel(hit: Pick<TranscriptSearchHit, "kind" | "toolKind">): string {
  switch (hit.kind) {
    case "user_message":
      return "Prompt";
    case "assistant_message":
      return "Reply";
    case "plan":
      return "Plan";
    case "subagent":
      return "Subagent";
    case "user_question":
      return "Question";
    case "approval_request":
      return "Approval";
    case "notice":
      return "Notice";
    case "hook_run":
      return "Hook";
    case "error":
      return "Error";
    case "tool_call":
      return TOOL_LABELS[hit.toolKind ?? "other"] ?? "Tool";
    default:
      return "Item";
  }
}

const TOOL_LABELS: Record<string, string> = {
  command: "Command",
  file_edit: "Edit",
  file_read: "Read",
  search: "Search",
  web: "Web",
  mcp: "Tool",
  browser: "Browser",
  other: "Tool",
};

/** What a tool-call kind is called in the filters, in a word. */
export function toolKindLabel(kind: ToolKind): string {
  return TOOL_LABELS[kind] ?? "Tool";
}

/** What each filterable item kind is called in the filters, in a word. */
export const TRANSCRIPT_KIND_LABELS: Record<TranscriptSearchKind, string> = {
  user_message: "Prompts",
  assistant_message: "Replies",
  plan: "Plans",
  tool_call: "Tool calls",
  subagent: "Subagents",
  user_question: "Questions",
  approval_request: "Approvals",
  notice: "Notices",
  hook_run: "Hooks",
  error: "Errors",
};

/** "PM" and "Orchestrator" for role sessions; null for ordinary agent sessions. */
export function roleBadge(role: Session["role"]): string | null {
  if (role === "pm") return "PM";
  if (role === "orchestrator") return "Orchestrator";
  return null;
}

/** A query with its filters, ready to save (the name is chosen when saving). */
export interface TranscriptSearchToSave {
  q: string;
  projectId?: string;
  role?: Role;
  kinds?: TranscriptSearchKind[];
  toolKinds?: ToolKind[];
  from?: string;
  to?: string;
  includeArchived?: boolean;
}

/** The same members in the same order, whatever order they were picked in (empty = none). */
function sameMembers(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const list = (v: readonly string[] | undefined) => [...new Set(v ?? [])].sort().join("\u0000");
  return list(a) === list(b);
}

/** The same instant, however it was written (both absent is the same open end). */
function sameInstant(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return !a && !b;
  const [ta, tb] = [Date.parse(a), Date.parse(b)];
  return Number.isNaN(ta) || Number.isNaN(tb) ? a === b : ta === tb;
}

/** The query as stored and compared: cleaned, with runs of whitespace collapsed to one space. */
export function normalizeSavedQuery(q: string): string {
  return cleanSearchQuery(q).replace(/\s+/g, " ");
}

/**
 * Whether two searches are the same search: the same normalized query and the same filters
 * (archived sessions included unless left out), so saving the search already on screen is a
 * no-op instead of a duplicate.
 */
export function sameTranscriptSearch(
  a: TranscriptSearchToSave,
  b: TranscriptSearchToSave,
): boolean {
  return (
    normalizeSavedQuery(a.q) === normalizeSavedQuery(b.q) &&
    (a.projectId || undefined) === (b.projectId || undefined) &&
    (a.role || undefined) === (b.role || undefined) &&
    sameMembers(a.kinds, b.kinds) &&
    sameMembers(a.toolKinds, b.toolKinds) &&
    sameInstant(a.from, b.from) &&
    sameInstant(a.to, b.to) &&
    (a.includeArchived !== false) === (b.includeArchived !== false)
  );
}

/**
 * A saved search's name as compared for uniqueness (§13, #107): trimmed and lower-cased, so
 * “Webhook retries” and “webhook retries” are the same name and cannot both be saved.
 */
export function normalizeSavedName(name: string): string {
  return name.trim().toLowerCase();
}

/** The saved search already carrying `name` (ignoring case), if any; `exceptId` skips one entry. */
export function findSavedSearchByName(
  saved: readonly SavedTranscriptSearch[],
  name: string,
  exceptId?: string,
): SavedTranscriptSearch | undefined {
  const wanted = normalizeSavedName(name);
  return saved.find((s) => s.id !== exceptId && normalizeSavedName(s.name) === wanted);
}

/** The saved search matching `toSave`, if that exact search was saved before. */
export function findSavedSearch(
  saved: readonly SavedTranscriptSearch[],
  toSave: TranscriptSearchToSave,
): SavedTranscriptSearch | undefined {
  return saved.find((s) => sameTranscriptSearch(s, toSave));
}

/**
 * What a saved search is filtered to, in a phrase ("Work project · PMs · no archived"), or
 * nothing when it searches everything. `projectName` names a project filter; without it a
 * project-filtered search just says so.
 */
export function savedSearchSummary(
  saved: {
    projectId?: string;
    role?: Role;
    kinds?: TranscriptSearchKind[];
    toolKinds?: ToolKind[];
    from?: string;
    to?: string;
    includeArchived?: boolean;
  },
  projectName?: string,
): string {
  const parts: string[] = [];
  if (saved.projectId) parts.push(projectName ?? "One project");
  if (saved.role)
    parts.push(
      saved.role === "pm" ? "PMs" : saved.role === "orchestrator" ? "Orchestrator" : "Agents",
    );
  if (saved.kinds?.length) parts.push(saved.kinds.map((k) => TRANSCRIPT_KIND_LABELS[k]).join(", "));
  if (saved.toolKinds?.length) parts.push(saved.toolKinds.map(toolKindLabel).join(", "));
  if (saved.from && saved.to) parts.push(`${saved.from.slice(0, 10)} – ${saved.to.slice(0, 10)}`);
  else if (saved.from) parts.push(`from ${saved.from.slice(0, 10)}`);
  else if (saved.to) parts.push(`until ${saved.to.slice(0, 10)}`);
  if (saved.includeArchived === false) parts.push("no archived");
  return parts.join(" · ");
}

type SearchSettings = Settings["search"];
const NO_SAVED: SearchSettings = { saved: [] };
const readSaved = (s: Snapshot | undefined): SearchSettings => s?.settings.search ?? NO_SAVED;

/**
 * The saved transcript searches (`settings.search.saved`, §13) and how to change them: a change
 * shows at once (the snapshot is updated in place) and is then saved, as with the model picker's
 * lists. Saving a search that is already saved, or past the cap, changes nothing and says so.
 */
export function useSavedTranscriptSearches() {
  const client = useClient();
  const queryClient = useQueryClient();
  const { saved } = useSnapshotData(readSaved, NO_SAVED);
  const current = () => readSaved(queryClient.getQueryData<Snapshot>(snapshotKey)).saved;

  const applyList = (next: SavedTranscriptSearch[]) => {
    queryClient.setQueryData<Snapshot>(snapshotKey, (s) =>
      s ? { ...s, settings: { ...s.settings, search: { saved: next } } } : s,
    );
    client.updateSettings({ search: { saved: next } }).catch((e: Error) => {
      toast.error("Saved search not saved", { description: e.message });
      void queryClient.invalidateQueries({ queryKey: snapshotKey });
    });
  };

  /**
   * Save a search under `name`; null (with a toast saying why) when that search is already
   * saved, when the name is already taken (names are unique ignoring case, #107), or the list
   * is full.
   */
  const save = (name: string, toSave: TranscriptSearchToSave): SavedTranscriptSearch | null => {
    const list = current();
    const existing = findSavedSearch(list, toSave);
    if (existing) {
      toast(`“${existing.name}” is already saved`);
      return null;
    }
    const clash = findSavedSearchByName(list, name);
    if (clash) {
      toast.error(`A saved search named “${clash.name}” already exists`, {
        description: "Saved search names must be unique — pick another name.",
      });
      return null;
    }
    if (list.length >= SAVED_TRANSCRIPT_SEARCH_MAX) {
      toast.error("Saved searches are full", {
        description: `Delete one first (at most ${SAVED_TRANSCRIPT_SEARCH_MAX} are kept).`,
      });
      return null;
    }
    const unique = <T>(values: T[] | undefined) =>
      values?.length ? [...new Set(values)] : undefined;
    const entry: SavedTranscriptSearch = {
      id: `saved_${crypto.randomUUID()}`,
      name: name.trim(),
      q: normalizeSavedQuery(toSave.q),
      ...(toSave.projectId ? { projectId: toSave.projectId } : {}),
      ...(toSave.role ? { role: toSave.role } : {}),
      ...(unique(toSave.kinds) ? { kinds: unique(toSave.kinds) } : {}),
      ...(unique(toSave.toolKinds) ? { toolKinds: unique(toSave.toolKinds) } : {}),
      ...(toSave.from ? { from: toSave.from } : {}),
      ...(toSave.to ? { to: toSave.to } : {}),
      includeArchived: toSave.includeArchived !== false,
      createdAt: new Date().toISOString(),
    };
    applyList([...list, entry]);
    toast.success(`Saved “${entry.name}”`);
    return entry;
  };

  /** Delete a saved search; the toast's Undo puts it back where it was. */
  const remove = (id: string) => {
    const list = current();
    const at = list.findIndex((s) => s.id === id);
    if (at < 0) return;
    applyList(list.filter((s) => s.id !== id));
    toast(`Deleted “${list[at]?.name}”`, {
      action: {
        label: "Undo",
        onClick: () => {
          const now = current();
          if (now.some((s) => s.id === id) || now.length >= SAVED_TRANSCRIPT_SEARCH_MAX) return;
          applyList([...now.slice(0, at), list[at] as SavedTranscriptSearch, ...now.slice(at)]);
        },
      },
    });
  };

  return {
    saved,
    save,
    remove,
    find: (toSave: TranscriptSearchToSave) => findSavedSearch(current(), toSave),
  };
}
