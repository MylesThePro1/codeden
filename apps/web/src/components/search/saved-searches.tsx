import { SAVED_TRANSCRIPT_SEARCH_MAX, type SavedTranscriptSearch } from "@codeden/contracts";
import { Bookmark, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useProject } from "@/lib/queries";
import { findSavedSearchByName, savedSearchSummary } from "@/lib/search";
import { cn } from "@/lib/utils";

function SavedChip({
  saved,
  active,
  onApply,
  onRemove,
}: {
  saved: SavedTranscriptSearch;
  active: boolean;
  onApply: (saved: SavedTranscriptSearch) => void;
  onRemove: (id: string) => void;
}) {
  const project = useProject(saved.projectId);
  const summary = savedSearchSummary(saved, project?.name);
  const label = saved.name === saved.q ? saved.q : saved.name;
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-full border py-0.5 pr-1 pl-2.5 text-[13px] transition-colors",
        active
          ? "border-primary/60 bg-accent text-foreground"
          : "border-border bg-background hover:bg-accent/60",
      )}
      title={summary ? `“${saved.q}” · ${summary}` : `“${saved.q}”`}
    >
      <button
        type="button"
        onClick={() => onApply(saved)}
        className="min-w-0 truncate focus-visible:outline-none"
        aria-current={active || undefined}
      >
        {label}
      </button>
      {summary && <span className="shrink-0 text-xs text-muted-foreground">{summary}</span>}
      <button
        type="button"
        onClick={() => onRemove(saved.id)}
        aria-label={`Delete saved search “${saved.name}”`}
        className="shrink-0 rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none"
      >
        <X className="size-3.5" />
      </button>
    </span>
  );
}

/**
 * The saved searches (§13) as chips under the search box: click one to run it (its query and
 * filters land in the URL), × deletes it (with Undo in the toast). The one matching what's on
 * screen is marked.
 */
export function SavedSearchChips({
  saved,
  activeId,
  onApply,
  onRemove,
}: {
  saved: readonly SavedTranscriptSearch[];
  activeId?: string;
  onApply: (saved: SavedTranscriptSearch) => void;
  onRemove: (id: string) => void;
}) {
  if (saved.length === 0) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1.5">
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <Bookmark className="size-3.5" />
        Saved
      </span>
      {saved.map((s) => (
        <SavedChip
          key={s.id}
          saved={s}
          active={s.id === activeId}
          onApply={onApply}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}

/**
 * Name a search before saving it (§13): the query is the default name, the filters it carries
 * are spelled out, a name already taken (ignoring case, #107) is refused here with the reason,
 * and a full list says so instead of offering a Save that cannot work.
 */
export function SaveSearchDialog({
  open,
  onOpenChange,
  q,
  saved,
  summary,
  full,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The query being saved; also the default name. */
  q: string;
  /** The saved searches, to refuse a name that is already taken. */
  saved: readonly SavedTranscriptSearch[];
  /** Filter summary under the query, empty when it searches everything. */
  summary: string;
  /** The saved list is at the cap. */
  full: boolean;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(q);
  useEffect(() => {
    if (open) setName(q);
  }, [open, q]);
  const clash = name.trim() ? findSavedSearchByName(saved, name) : undefined;
  const ready = name.trim().length > 0 && !full && !clash;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save this search</DialogTitle>
          <DialogDescription>
            “{q}”{summary ? ` · ${summary}` : ""} — saved searches re-run from here and the command
            palette.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready) return;
            onSave(name.trim());
            onOpenChange(false);
          }}
          className="space-y-1.5"
        >
          <Label htmlFor="save-search-name">Name</Label>
          <Input
            id="save-search-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={q}
            maxLength={80}
          />
          {clash && (
            <p className="text-xs text-destructive">
              A saved search named “{clash.name}” already exists — names must be unique.
            </p>
          )}
          {full && (
            <p className="text-xs text-muted-foreground">
              You have {SAVED_TRANSCRIPT_SEARCH_MAX} saved searches — delete one to save another.
            </p>
          )}
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!ready}
            onClick={() => {
              onSave(name.trim());
              onOpenChange(false);
            }}
          >
            Save search
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
