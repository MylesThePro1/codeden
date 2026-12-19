import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Markdown } from "@/components/thread/markdown";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-13` as `13 Dec 2026`; anything else is shown as it came. */
function formatReleaseDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day || !MONTHS[month - 1]) return date;
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/**
 * "What's new": every release after the running version up to `version`, newest first, each
 * with its own notes (GitHub Release body or CHANGELOG). Without a list, `version`'s notes.
 */
export function WhatsNewDialog({
  version,
  open,
  onOpenChange,
  onUpdate,
}: {
  version: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shown as "Update now" when the running copy can update itself. */
  onUpdate?: () => void;
}) {
  const client = useClient();
  const notes = useQuery({
    queryKey: ["update-notes", version],
    queryFn: () => client.updates.notes(version),
    enabled: open,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const releases = notes.data?.releases ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl" data-testid="whats-new">
        <DialogHeader>
          <DialogTitle>What's new in CodeDen {version}</DialogTitle>
          <DialogDescription>Release notes from the CodeDen repository.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto text-sm" data-testid="whats-new-notes">
          {notes.isPending ? (
            <p className="text-muted-foreground">Loading the release notes...</p>
          ) : releases.length > 0 ? (
            <div className="space-y-5">
              {releases.map((release) => (
                <section key={release.version} data-testid="whats-new-release">
                  <h3 className="sticky top-0 z-10 mb-1.5 bg-popover py-1 font-medium text-sm">
                    {release.version}
                    {release.date && (
                      <span className="text-muted-foreground">
                        {" "}
                        · {formatReleaseDate(release.date)}
                      </span>
                    )}
                  </h3>
                  <Markdown>{release.body}</Markdown>
                </section>
              ))}
            </div>
          ) : notes.data?.body ? (
            <Markdown>{notes.data.body}</Markdown>
          ) : (
            <p className="text-muted-foreground">
              The release notes couldn't be loaded. Read them on the release page.
            </p>
          )}
        </div>
        <DialogFooter>
          {notes.data?.url && (
            <Button variant="ghost" size="sm" asChild>
              <a href={notes.data.url} target="_blank" rel="noreferrer">
                <ExternalLink /> {releases.length > 0 ? "Full changelog" : "Release page"}
              </a>
            </Button>
          )}
          {onUpdate && (
            <Button
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onUpdate();
              }}
            >
              Update now
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
