import { ShieldCheck } from "lucide-react";
import { MultiFileDiff } from "@/components/on-demand";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DIFF_SURFACE_CSS } from "@/lib/diff-theme";
import { useDiffThemes } from "@/lib/theme/diff-theme";
import { useResolvedTheme } from "@/stores/theme";

/** Diff preview before a file is overwritten (§12.4). */
export function SaveDiffDialog({
  open,
  onOpenChange,
  path,
  before,
  after,
  onConfirm,
  saving,
  replaces = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  path: string;
  before: string;
  after: string;
  onConfirm: () => void;
  saving?: boolean;
  /** The file changed while this was written: say what saving does to that change. */
  replaces?: boolean;
}) {
  const theme = useResolvedTheme();
  const syntax = useDiffThemes();
  const name = path.split(/[\\/]/).at(-1) ?? path;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Review changes to {name}</DialogTitle>
          <DialogDescription className="font-mono text-2xs">{path}</DialogDescription>
        </DialogHeader>
        {replaces && (
          <p className="text-xs text-muted-foreground">
            The file changed on disk while you were editing. Lines marked as removed are in the file
            now and go away when you save.
          </p>
        )}
        <div className="max-h-[55dvh] overflow-auto rounded-lg border border-border scroll-thin">
          <MultiFileDiff
            oldFile={{ name, contents: before }}
            newFile={{ name, contents: after }}
            options={{
              theme: syntax,
              unsafeCSS: DIFF_SURFACE_CSS,
              themeType: theme,
              diffStyle: "unified",
              overflow: "wrap",
              disableFileHeader: true,
            }}
          />
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <ShieldCheck className="size-3.5 text-status-done" /> A backup is saved before the file
            is overwritten.
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Keep editing
            </Button>
            <Button onClick={onConfirm} disabled={saving}>
              {saving ? "Saving…" : "Save to file"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
