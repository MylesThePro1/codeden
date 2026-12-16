import {
  type Role,
  SAVED_TRANSCRIPT_SEARCH_MAX,
  type SavedTranscriptSearch,
  ToolKind,
  type TranscriptSearchHit,
  TranscriptSearchKind,
} from "@codeden/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bookmark, Check, Loader2, SearchX, TextSearch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EmptyState } from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { SavedSearchChips, SaveSearchDialog } from "@/components/search/saved-searches";
import { SnippetText } from "@/components/search/snippet-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ago } from "@/lib/format";
import { useProject, useSession, useSnapshotData } from "@/lib/queries";
import {
  canSearchTranscripts,
  findSavedSearch,
  hitKindLabel,
  hitLinkSearch,
  roleBadge,
  savedSearchSummary,
  TRANSCRIPT_KIND_LABELS,
  type TranscriptSearchFilters,
  toolKindLabel,
  useDebouncedValue,
  useSavedTranscriptSearches,
  useTranscriptSearchPages,
} from "@/lib/search";
import { cn } from "@/lib/utils";
import { PageHeader } from "./page-header";

const PAGE = 50;
const ALL = "all";
const ROLES: { value: Role; label: string }[] = [
  { value: "agent", label: "Agents" },
  { value: "pm", label: "PMs" },
  { value: "orchestrator", label: "Orchestrator" },
];

function Badge({ children }: { children: string }) {
  return (
    <span className="shrink-0 rounded-sm border border-border px-1 text-3xs text-muted-foreground">
      {children}
    </span>
  );
}

function HitRow({ hit }: { hit: TranscriptSearchHit }) {
  // An older archived session isn't in the snapshot: it is fetched by id.
  const session = useSession(hit.sessionId);
  const project = useProject(session?.projectId);
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: hit.sessionId }}
      search={hitLinkSearch(hit)}
      className="block rounded-lg px-3 py-2.5 transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none"
    >
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        {session && <StatusDot status={session.status} />}
        <span className="min-w-0 truncate font-medium">
          {session ? (session.title ?? session.purpose) : "Session"}
        </span>
        {project && (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{project.name}</span>
        )}
        <Badge>{(session && roleBadge(session.role)) ?? "Agent"}</Badge>
        {session?.archivedAt && <Badge>Archived</Badge>}
        <span className="ml-auto shrink-0 pl-2 text-2xs text-muted-foreground" title={hit.ts}>
          {ago(hit.ts)}
        </span>
      </div>
      <div className="mt-1 flex min-w-0 gap-2 text-xs leading-relaxed">
        <span className="w-16 shrink-0 text-muted-foreground/70">{hitKindLabel(hit)}</span>
        <SnippetText parts={hit.snippet} className="line-clamp-2 text-muted-foreground" />
      </div>
    </Link>
  );
}

function Results({ q, filters }: { q: string; filters: TranscriptSearchFilters }) {
  const { hits, query, error, searching, hasMore, loadingMore, loadMore } =
    useTranscriptSearchPages(q, { ...filters, limit: PAGE });

  if (!q.trim()) {
    return (
      <EmptyState icon={<TextSearch />} title="Search every transcript" className="py-16">
        Find what was asked, answered or run in any session, archived ones included: a message, a
        command, a file path.
      </EmptyState>
    );
  }
  if (!canSearchTranscripts(q)) {
    return (
      <EmptyState icon={<TextSearch />} title="Keep typing" className="py-16">
        Search needs a word of at least 3 characters.
      </EmptyState>
    );
  }
  if (error) {
    return (
      <EmptyState icon={<SearchX />} title="Couldn't search transcripts" className="py-16">
        {error.message}
      </EmptyState>
    );
  }
  if (!hits) {
    return (
      <div className="space-y-4 px-3 pt-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-5/6" />
          </div>
        ))}
      </div>
    );
  }
  if (hits.length === 0 && !hasMore) {
    return (
      <EmptyState icon={<SearchX />} title="No matches" className="py-16">
        Nothing in{" "}
        {filters.projectId || filters.role || filters.includeArchived === false
          ? "these sessions"
          : "any transcript"}{" "}
        contains every word of “{query}”.
      </EmptyState>
    );
  }
  return (
    <div className={searching ? "opacity-70 transition-opacity" : undefined}>
      <div className="divide-y divide-border/60">
        {hits.map((hit) => (
          <HitRow key={`${hit.sessionId}:${hit.itemId}`} hit={hit} />
        ))}
      </div>
      {hasMore && (
        <div className="flex justify-center pt-4">
          <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
            {loadingMore && <Loader2 className="animate-spin" />}
            {hits.length === 0 ? "Search older transcripts" : "Load more"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The `/search` URL parameters for a query and its filters. */
function toSearch(q: string, f: TranscriptSearchFilters) {
  return {
    q: q || undefined,
    project: f.projectId,
    role: f.role,
    kinds: f.kinds?.length ? f.kinds.join(",") : undefined,
    toolKinds: f.toolKinds?.length ? f.toolKinds.join(",") : undefined,
    from: f.from,
    to: f.to,
    archived: f.includeArchived === false ? (false as const) : undefined,
  };
}

/** The value of a date input for an ISO timestamp, in local time (`yyyy-mm-dd`). */
function dateValue(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight at the start of a `yyyy-mm-dd` date, as an ISO timestamp. */
function dayStartISO(date: string): string | undefined {
  return date ? new Date(`${date}T00:00:00`).toISOString() : undefined;
}

/** The last moment of a `yyyy-mm-dd` date, local time, as an ISO timestamp. */
function dayEndISO(date: string): string | undefined {
  return date ? new Date(`${date}T23:59:59.999`).toISOString() : undefined;
}

/** Toggle one value in a filter list; an emptied list is no filter. */
function toggleValue<T>(list: readonly T[] | undefined, value: T): T[] | undefined {
  const next = list?.includes(value) ? list.filter((x) => x !== value) : [...(list ?? []), value];
  return next.length > 0 ? next : undefined;
}

/** One row of toggle chips for a multi-value filter (kinds, tool kinds). */
function FilterChips<T extends string>({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  selected: readonly T[] | undefined;
  onToggle: (value: T) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      {options.map((o) => {
        const active = selected?.includes(o.value) ?? false;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(o.value)}
            className={cn(
              "rounded-full border px-2 py-0.5 text-xs transition-colors focus-visible:outline-none",
              active
                ? "border-primary/60 bg-accent text-foreground"
                : "border-border bg-background text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The filters for the results: project, role and archived sessions in the first row, then the
 * item filters (#107) — kinds and tool kinds as toggle chips, and a date range — applied
 * server-side after the bounded candidate scan, so a filtered empty page can still have older
 * matches below the cursor (see the note under the results).
 */
function Filters({
  filters,
  onChange,
}: {
  filters: TranscriptSearchFilters;
  onChange: (next: TranscriptSearchFilters) => void;
}) {
  const projects = useSnapshotData((s) => s.projects, []);
  return (
    <div className="mb-4 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={filters.projectId ?? ALL}
          onValueChange={(v) => onChange({ ...filters, projectId: v === ALL ? undefined : v })}
        >
          <SelectTrigger size="sm" className="w-44" aria-label="Project">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All projects</SelectItem>
            {projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filters.role ?? ALL}
          onValueChange={(v) => onChange({ ...filters, role: v === ALL ? undefined : (v as Role) })}
        >
          <SelectTrigger size="sm" className="w-36" aria-label="Role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All roles</SelectItem>
            {ROLES.map((r) => (
              <SelectItem key={r.value} value={r.value}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-1 flex items-center gap-2">
          <Switch
            id="search-archived"
            checked={filters.includeArchived !== false}
            onCheckedChange={(includeArchived) => onChange({ ...filters, includeArchived })}
          />
          <label htmlFor="search-archived" className="text-xs text-muted-foreground">
            Archived sessions
          </label>
        </span>
        <span className="ml-1 flex items-center gap-1.5">
          <label htmlFor="search-from" className="text-xs text-muted-foreground">
            From
          </label>
          <Input
            id="search-from"
            type="date"
            value={dateValue(filters.from)}
            onChange={(e) => onChange({ ...filters, from: dayStartISO(e.target.value) })}
            className="h-8 w-36 px-2 text-xs"
          />
          <label htmlFor="search-to" className="ml-1 text-xs text-muted-foreground">
            To
          </label>
          <Input
            id="search-to"
            type="date"
            value={dateValue(filters.to)}
            onChange={(e) => onChange({ ...filters, to: dayEndISO(e.target.value) })}
            className="h-8 w-36 px-2 text-xs"
          />
        </span>
      </div>
      <FilterChips
        label="Kind:"
        options={TranscriptSearchKind.options.map((k) => ({
          value: k,
          label: TRANSCRIPT_KIND_LABELS[k],
        }))}
        selected={filters.kinds}
        onToggle={(kinds) => onChange({ ...filters, kinds: toggleValue(filters.kinds, kinds) })}
      />
      <FilterChips
        label="Tool:"
        options={ToolKind.options.map((k) => ({ value: k, label: toolKindLabel(k) }))}
        selected={filters.toolKinds}
        onToggle={(toolKinds) =>
          onChange({ ...filters, toolKinds: toggleValue(filters.toolKinds, toolKinds) })
        }
      />
    </div>
  );
}

/**
 * Transcript search results (§13): every match for `q`, newest first, a page at a time, with
 * its session, project, role, archived state, a highlighted snippet and when it was said.
 * Filters by project, role, item kind, tool kind and date, and can leave out archived
 * sessions. A match opens its session there (and a subagent's thread at the item). The current
 * search can be saved under a name (with its filters) and re-run from the saved chips or the
 * command palette. The footer under the results says plainly that a filtered empty page is
 * bounded-scan output, not proof that nothing older matches (#107).
 */
export function SearchPage({ q, filters }: { q: string; filters: TranscriptSearchFilters }) {
  const navigate = useNavigate();
  const { saved, save, remove } = useSavedTranscriptSearches();
  const [saveOpen, setSaveOpen] = useState(false);
  const activeSaved = findSavedSearch(
    saved,
    q
      ? {
          q,
          projectId: filters.projectId,
          role: filters.role,
          kinds: filters.kinds,
          toolKinds: filters.toolKinds,
          from: filters.from,
          to: filters.to,
          includeArchived: filters.includeArchived,
        }
      : { q: "" },
  );
  const filterProject = useProject(filters.projectId);
  const [text, setText] = useState(q);
  const settled = useDebouncedValue(text, 250);
  const lastSettled = useRef(settled);

  // Typing updates the URL once it settles; back and forward update the box.
  useEffect(() => {
    if (settled === lastSettled.current) return;
    lastSettled.current = settled;
    if (settled.trim() === q) return;
    void navigate({ to: "/search", search: toSearch(settled.trim(), filters), replace: true });
  }, [settled, q, filters, navigate]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only follow outside URL changes.
  useEffect(() => {
    if (q !== text.trim()) setText(q);
  }, [q]);

  return (
    <>
      <PageHeader
        icon={<TextSearch />}
        title="Search transcripts"
        meta="Messages, replies, commands and file paths across every session, newest first"
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 sm:py-6">
          <div className="mb-3 flex items-start gap-2">
            <div className="relative min-w-0 flex-1">
              <TextSearch className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                autoFocus
                type="search"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="webhook retry, prisma migrate, src/cart…"
                aria-label="Search transcripts"
                className="h-10 pl-9"
              />
            </div>
            {activeSaved ? (
              <Button
                variant="outline"
                className="h-10 shrink-0"
                disabled
                title={`Saved as “${activeSaved.name}”`}
              >
                <Check />
                Saved
              </Button>
            ) : (
              <Button
                variant="outline"
                className="h-10 shrink-0"
                disabled={!canSearchTranscripts(q)}
                title="Save this search and its filters to re-run later"
                onClick={() => setSaveOpen(true)}
              >
                <Bookmark />
                Save search
              </Button>
            )}
          </div>
          <Filters
            filters={filters}
            onChange={(next) =>
              navigate({ to: "/search", search: toSearch(q, next), replace: true })
            }
          />
          <SavedSearchChips
            saved={saved}
            activeId={activeSaved?.id}
            onApply={(s: SavedTranscriptSearch) =>
              navigate({
                to: "/search",
                search: toSearch(s.q, {
                  projectId: s.projectId,
                  role: s.role,
                  kinds: s.kinds,
                  toolKinds: s.toolKinds,
                  from: s.from,
                  to: s.to,
                  includeArchived: s.includeArchived,
                }),
              })
            }
            onRemove={remove}
          />
          <Results q={q} filters={filters} />
          {q && canSearchTranscripts(q) && (
            <p className="mt-8 border-t border-border/60 pt-3 text-xs text-muted-foreground">
              Search scans the newest 2,000 candidates at a time, then stops. With filters on, an
              empty page doesn't prove nothing older matches — choose Load more to keep scanning, or
              loosen the filters.
            </p>
          )}
          <SaveSearchDialog
            open={saveOpen}
            onOpenChange={setSaveOpen}
            q={q}
            saved={saved}
            summary={savedSearchSummary(
              {
                projectId: filters.projectId,
                role: filters.role,
                kinds: filters.kinds,
                toolKinds: filters.toolKinds,
                from: filters.from,
                to: filters.to,
                includeArchived: filters.includeArchived,
              },
              filterProject?.name,
            )}
            full={saved.length >= SAVED_TRANSCRIPT_SEARCH_MAX}
            onSave={(name) => save(name, { q, ...filters })}
          />
        </div>
      </div>
    </>
  );
}
