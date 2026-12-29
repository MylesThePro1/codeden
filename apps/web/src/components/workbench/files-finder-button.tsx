import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openFilesFinder } from "@/lib/file-finder";

/** Open and focus the Files-tab quick finder from the workbench toolbar. */
export function FilesFinderButton() {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 shrink-0 gap-1.5 px-2 text-[12px] text-muted-foreground"
      onClick={openFilesFinder}
      title="Find file (Ctrl+P)"
    >
      <Search className="size-3.5" />
      Find file
    </Button>
  );
}
