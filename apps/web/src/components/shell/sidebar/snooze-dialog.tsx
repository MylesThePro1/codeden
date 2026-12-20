import { useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Ask for a custom snooze time (#266). The session keeps running: it is only hidden from the
 * sidebar and its notifications stay quiet until then.
 */
export function SnoozeDialog({
  open,
  onOpenChange,
  onSnooze,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (until: string) => void;
}) {
  const [value, setValue] = useState("");
  const parsed = value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null;
  const future = parsed !== null && parsed.getTime() > Date.now();
  const confirm = () => {
    if (!parsed || !future) return;
    onSnooze(parsed.toISOString());
    onOpenChange(false);
    setValue("");
  };
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Snooze this session until…</AlertDialogTitle>
        </AlertDialogHeader>
        <Input
          type="datetime-local"
          aria-label="Snooze until"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          It keeps running. It is hidden from the sidebar, and its notifications stay quiet, until
          then.
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button disabled={!future} onClick={confirm}>
            Snooze
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
